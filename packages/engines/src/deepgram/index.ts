/**
 * Deepgram streaming engine (DESIGN §3/§4): Nova-3 / Nova-2 over `wss://<host>/v1/listen`.
 *
 * - Auth in the browser: WebSocket subprotocols `['token', <apiKey>]` (custom headers are impossible there).
 * - Audio: PCM16 LE 16 kHz mono as binary frames; `KeepAlive` text frames when no audio flowed for a few seconds;
 *   `CloseStream` + wait for the server's close to flush the last finals.
 * - Segments: interim and final `Results` of the same chunk share `start`; the segKey is `start` in ms. With
 *   diarization a chunk is split into contiguous per-speaker runs (`<ms>`, `<ms>.1`, …).
 * - Reconnect/replay/teardown come from {@link createResilientSession}. The shared layer replays audio that has not
 *   yet been sent to the old link; on top of that each new link first re-sends the audio since the last *final*
 *   (kept in {@link Shared.buffer}), because the interims of the dropped link are retracted and must be
 *   transcribed again.
 */
import type { RuntimeEnv } from '@dc/core';
import { platform } from '@dc/platform';
import { floatToPcm16, pcm16Bytes } from '../pcm';
import { SttError } from '../errors';
import { ReplayBuffer } from '../replay';
import { createResilientSession, type Link, type LinkHandlers, type ResilientOptions } from '../resilient';
import { OpenSegments } from '../segments';
import type { Capability, EnginePricing, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { classifyHandshakeFailure, connectWebSocket, type WebSocketCtor } from '../wsConnect';
import {
  buildQuery,
  ENDPOINTING_MAX_MS,
  ENDPOINTING_MIN_MS,
  isValidApiKey,
  joinWords,
  NOVA3_LANGUAGES,
  parseMessage,
  readConfig,
  resolveEndpoint,
  runKey,
  speakerRuns,
  toDeepgramLanguage,
  wordText,
  type DgResults,
  type Run,
} from './protocol';

export { NOVA3_LANGUAGES, toDeepgramLanguage } from './protocol';

const SAMPLES_PER_MS = 16;
const SAMPLE_RATE = 16000;
const WS_OPEN = 1;
const CHUNK_SAMPLES = 1600; // 100 ms
const CLOSE_STREAM = JSON.stringify({ type: 'CloseStream' });
const KEEP_ALIVE = JSON.stringify({ type: 'KeepAlive' });

export type DeepgramDeps = {
  /** default `globalThis.WebSocket` */
  WebSocketCtor?: WebSocketCtor;
  /** REST probe used after a failed handshake, default `platform.http.fetch` */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** monotonic ms clock, default `performance.now` */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  /** send `KeepAlive` when no audio went out for this long, default 3000 (Deepgram closes after ~12 s of silence) */
  keepAliveAfterMs?: number;
  /** how long `close()` waits for the server to flush after `CloseStream`, default 4000 */
  closeWaitMs?: number;
  /** WebSocket handshake timeout, default 10000 */
  connectTimeoutMs?: number;
  /** timing overrides handed to the resilient session (backoff, replay window, …) */
  resilient?: Partial<Pick<ResilientOptions, 'backoff' | 'replaySeconds' | 'stableMs' | 'closeTimeoutMs' | 'random'>>;
};

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    model: {
      type: 'string',
      enum: ['nova-3', 'nova-2'],
      default: 'nova-3',
      title: 'Model',
      titleKey: 'deepgram:config.model',
      description: 'Nova-3 is the most accurate and supports keyterms; Nova-2 is the previous generation.',
      descriptionKey: 'deepgram:config.modelHint',
    },
    multilingual: {
      type: 'boolean',
      default: false,
      title: 'Multilingual (code-switching)',
      titleKey: 'deepgram:config.multilingual',
      description: 'Detect the language per sentence instead of using the session language. Slightly more expensive.',
      descriptionKey: 'deepgram:config.multilingualHint',
    },
    diarize: {
      type: 'boolean',
      default: true,
      title: 'Speaker labels',
      titleKey: 'deepgram:config.diarize',
      description: 'Let Deepgram tell speakers apart in one audio source. Billed as an add-on.',
      descriptionKey: 'deepgram:config.diarizeHint',
    },
    smartFormat: {
      type: 'boolean',
      default: true,
      title: 'Smart formatting',
      titleKey: 'deepgram:config.smartFormat',
      description: 'Format numbers, dates and similar. Included in the price.',
      descriptionKey: 'deepgram:config.smartFormatHint',
    },
    endpointingMs: {
      type: 'integer',
      default: 300,
      minimum: ENDPOINTING_MIN_MS,
      maximum: ENDPOINTING_MAX_MS,
      title: 'Pause before a sentence is final (ms)',
      titleKey: 'deepgram:config.endpointingMs',
      description: 'Shorter = text is finalized faster but may split sentences at pauses.',
      descriptionKey: 'deepgram:config.endpointingMsHint',
    },
    region: {
      type: 'string',
      enum: ['us', 'eu'],
      default: 'us',
      title: 'Region',
      titleKey: 'deepgram:config.region',
      description: 'EU keeps audio processing inside the European Union (needs an EU-enabled project).',
      descriptionKey: 'deepgram:config.regionHint',
    },
    endpoint: {
      type: 'string',
      title: 'Custom endpoint',
      titleKey: 'deepgram:config.endpoint',
      description: 'Self-hosted Deepgram or a proxy, e.g. wss://deepgram.example.org. Overrides the region.',
      descriptionKey: 'deepgram:config.endpointHint',
    },
  },
};

/**
 * List prices, USD per audio minute, pay-as-you-go streaming (https://deepgram.com/pricing, checked 2026-12).
 * Nova-3 is currently on promotional pricing (regular: 0.0077 monolingual / 0.0092 multilingual); Nova-2 is
 * $0.35/hour on the same page. Add-ons: speaker diarization 0.0020, keyterm prompting 0.0013 (Nova-3 only).
 */
const PRICE = { nova3: 0.0048, nova3Multi: 0.0058, nova2: 0.0058, diarization: 0.002, keyterm: 0.0013 } as const;

function pricing(config?: Record<string, unknown>): EnginePricing {
  const c = readConfig(config);
  let perMinute = c.model === 'nova-2' ? PRICE.nova2 : c.multilingual ? PRICE.nova3Multi : PRICE.nova3;
  if (c.diarize) perMinute += PRICE.diarization;
  // the vocabulary is only known when a session opens: price it in as an upper bound
  if (c.model === 'nova-3') perMinute += PRICE.keyterm;
  return { perMinuteUsd: Math.round(perMinute * 1e4) / 1e4, noteKey: 'deepgram:pricing.note' };
}

export function createDeepgramEngine(deps: DeepgramDeps = {}): SttEngine {
  return {
    id: 'deepgram',
    label: 'Deepgram',
    credentialFields: [
      {
        key: 'apiKey',
        kind: 'secret',
        labelKey: 'deepgram:credentials.apiKey',
        descriptionKey: 'deepgram:credentials.apiKeyHint',
        required: true,
      },
    ],
    loopbackTest: true,
    pricing,
    privacy(config) {
      const endpoint = resolveEndpoint(readConfig(config));
      return { key: `deepgram:privacy.${endpoint.kind}`, params: { host: endpoint.host, region: endpoint.kind } };
    },
    capabilities(_env: RuntimeEnv, config?: Record<string, unknown>): Capability {
      const c = readConfig(config);
      return {
        streaming: true,
        interim: true,
        diarization: c.diarize ? 'streaming' : 'none',
        wordTimestamps: true,
        trackInput: true,
        // Deepgram's documented pay-as-you-go limit is 150 concurrent streams per project; this app-level cap is
        // deliberately far lower so that a handful of guests cannot exhaust a shared key's concurrency.
        maxConcurrentSessions: 20,
        auth: ['apiKey'],
        backend: 'never',
        platforms: ['web', 'android', 'ios'],
        offline: false,
        languages: c.multilingual || c.model !== 'nova-3' ? 'dynamic' : [...NOVA3_LANGUAGES],
      };
    },
    configSchema,
    async open(opts: OpenOptions): Promise<SttSession> {
      const cred = opts.credentials;
      if (cred.kind !== 'apiKey' || cred.apiKey.trim() === '') {
        throw new SttError('no-credentials', 'A Deepgram API key is required', { fatal: true });
      }
      const apiKey = cred.apiKey.trim();
      if (!isValidApiKey(apiKey)) throw new SttError('auth', 'The Deepgram API key contains invalid characters', { fatal: true });

      const config = readConfig(opts.config);
      const endpoint = resolveEndpoint(config);
      const language = toDeepgramLanguage(opts.language);
      if (!config.multilingual && language === undefined && config.model === 'nova-3') {
        throw new SttError('language-not-supported', `Deepgram Nova-3 does not support "${opts.language}"`, { fatal: true });
      }
      const query = buildQuery({ config, language: language ?? opts.language.split(/[-_]/)[0] ?? 'en', vocabulary: opts.vocabulary });
      const url = `${endpoint.listenUrl}?${query}`;

      const doFetch = deps.fetch ?? ((input, init) => platform.http.fetch(input, init));
      const probe = async (): Promise<'ok' | 'unauthorized' | 'unreachable'> => {
        if (opts.signal.aborted) return 'unreachable';
        try {
          const res = await doFetch(endpoint.probeUrl, { method: 'GET', headers: { Authorization: `Token ${apiKey}` }, signal: opts.signal });
          if (res.status === 401 || res.status === 403) return 'unauthorized';
          return res.ok ? 'ok' : 'unreachable';
        } catch {
          return 'unreachable';
        }
      };

      const timers = {
        now: deps.now ?? (() => performance.now()),
        setT: deps.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)),
        clearT: deps.clearTimeoutFn ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      };
      const shared: Shared = { buffer: new ReplayBuffer(deps.resilient?.replaySeconds ?? 10), ackSample: 0 };
      const linkConfig: LinkConfig = {
        diarize: config.diarize,
        keepAliveAfterMs: deps.keepAliveAfterMs ?? 3000,
        closeWaitMs: deps.closeWaitMs ?? 4000,
        ...timers,
      };

      return createResilientSession({
        source: opts.source,
        signal: opts.signal,
        now: timers.now,
        setTimeoutFn: timers.setT,
        clearTimeoutFn: timers.clearT,
        ...deps.resilient,
        async connect(handlers, ctx) {
          let ws: WebSocket;
          try {
            ws = await connectWebSocket(url, ['token', apiKey], {
              ctor: deps.WebSocketCtor,
              timeoutMs: deps.connectTimeoutMs,
              signal: opts.signal,
            });
          } catch (e) {
            throw await classifyHandshakeFailure(e, ctx.attempt, probe);
          }
          return new DeepgramLink(ws, handlers, shared, linkConfig);
        },
      });
    },
  };
}

/** The shared engine instance; the app registers it with `registerEngine`. */
export const deepgramEngine: SttEngine = createDeepgramEngine();

// ───────────────────────── link ─────────────────────────

/** State that outlives a single connection of one session. */
type Shared = {
  /** the audio handed to links, so a reconnect can resend what was not finalized yet */
  buffer: ReplayBuffer;
  /** absolute source sample up to which finals were delivered */
  ackSample: number;
};

type LinkConfig = {
  diarize: boolean;
  keepAliveAfterMs: number;
  closeWaitMs: number;
  now: () => number;
  setT: (fn: () => void, ms: number) => unknown;
  clearT: (handle: unknown) => void;
};

/** `provider` = samples sent on this connection (the provider's clock), `source` = the matching absolute source sample. */
type Anchor = { provider: number; source: number };

const AUTH_CLOSE_REASON = /unauthori[sz]ed|forbidden|invalid (credentials|api key|token)|authentication/i;

class DeepgramLink implements Link {
  private readonly segs: OpenSegments;
  private readonly anchors: Anchor[] = [];
  /** interim runs currently shown per chunk start (ms) */
  private readonly open = new Map<number, number>();
  private providerSamples = 0;
  private sourceEnd: number | undefined;
  private primed = false;
  private closing = false;
  private closePromise: Promise<void> | undefined;
  private lastActivity: number;
  private keepAliveTimer: unknown;
  private readonly closeWaiters = new Set<() => void>();

  constructor(
    private readonly ws: WebSocket,
    private readonly handlers: LinkHandlers,
    private readonly shared: Shared,
    private readonly cfg: LinkConfig,
  ) {
    this.segs = new OpenSegments((ev) => handlers.emit(ev));
    this.lastActivity = cfg.now();
    ws.addEventListener('message', (ev) => this.onMessage(ev.data));
    ws.addEventListener('close', (ev) => this.onClose(ev));
    this.scheduleKeepAlive();
  }

  // ───────────────────────── audio ─────────────────────────

  send(pcm: Float32Array, startSample?: number): void {
    const start = startSample ?? this.sourceEnd ?? 0;
    if (!this.primed) {
      this.primed = true;
      // audio of the previous connection(s) after the last final: its interims were retracted, transcribe it again
      const tail = this.shared.buffer.takeSince(this.shared.ackSample);
      for (let i = 0; i < tail.data.length; i += CHUNK_SAMPLES) {
        this.transmit(tail.data.subarray(i, i + CHUNK_SAMPLES), tail.startSample + i);
      }
    }
    this.transmit(pcm, start);
    this.shared.buffer.push(pcm, start);
  }

  private transmit(pcm: Float32Array, start: number): void {
    if (pcm.length === 0 || this.ws.readyState !== WS_OPEN) return;
    if (this.sourceEnd !== start) this.anchors.push({ provider: this.providerSamples, source: start });
    this.sourceEnd = start + pcm.length;
    this.providerSamples += pcm.length;
    // `pcm16Bytes` allocates a fresh `ArrayBuffer`; only its declared type is the wider `ArrayBufferLike`
    this.ws.send(pcm16Bytes(floatToPcm16(pcm)) as Uint8Array<ArrayBuffer>);
    this.lastActivity = this.cfg.now();
  }

  /** Provider time (s since this connection's first sample) → absolute source sample. */
  private toSourceSample(seconds: number): number {
    const p = Math.round(seconds * SAMPLE_RATE);
    let anchor: Anchor | undefined = this.anchors[0];
    for (const a of this.anchors) {
      if (a.provider > p) break;
      anchor = a;
    }
    return anchor ? anchor.source + (p - anchor.provider) : p;
  }

  private toSourceMs(seconds: number): number {
    return Math.round(this.toSourceSample(seconds) / SAMPLES_PER_MS);
  }

  // ───────────────────────── keep-alive ─────────────────────────

  private scheduleKeepAlive(): void {
    const every = Math.max(10, Math.round(this.cfg.keepAliveAfterMs / 3));
    this.keepAliveTimer = this.cfg.setT(() => {
      this.keepAliveTimer = undefined;
      if (this.closing || this.ws.readyState !== WS_OPEN) return;
      if (this.cfg.now() - this.lastActivity > this.cfg.keepAliveAfterMs) {
        try {
          this.ws.send(KEEP_ALIVE);
          this.lastActivity = this.cfg.now();
        } catch {
          /* the close event reports the broken socket */
        }
      }
      this.scheduleKeepAlive();
    }, every);
  }

  private stopKeepAlive(): void {
    if (this.keepAliveTimer !== undefined) this.cfg.clearT(this.keepAliveTimer);
    this.keepAliveTimer = undefined;
  }

  // ───────────────────────── messages ─────────────────────────

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    const msg = parseMessage(data);
    if (msg.type === 'Results') this.onResults(msg);
    else if (msg.type === 'Error') {
      this.handlers.emit({ type: 'error', fatal: false, code: 'provider-error', message: `${msg.variant}: ${msg.description}` });
    }
  }

  private onResults(r: DgResults): void {
    const startMs = Math.round(r.start * 1000);
    const wordsHaveSpeakers = this.cfg.diarize && r.words.some((w) => w.speaker !== undefined);
    const runs: Run[] = r.words.length === 0 ? [] : wordsHaveSpeakers ? speakerRuns(r.words) : [{ speaker: undefined, words: r.words }];
    const previous = this.open.get(startMs) ?? 0;

    type Item = { key: string; text: string; t0: number; t1: number; speaker: string | undefined; run: Run | undefined };
    const items: Item[] = runs.map((run, k) => {
      const first = run.words[0]!;
      const last = run.words[run.words.length - 1]!;
      return {
        key: runKey(startMs, k),
        // one run = the whole chunk: keep Deepgram's own transcript (correct spacing in every script)
        text: runs.length === 1 && r.transcript.trim() !== '' ? r.transcript.trim() : joinWords(run.words),
        t0: this.toSourceMs(first.start),
        t1: this.toSourceMs(last.end),
        speaker: run.speaker === undefined ? undefined : String(run.speaker),
        run,
      };
    });
    if (items.length === 0 && r.transcript.trim() !== '') {
      // words missing (should not happen): fall back to the chunk bounds
      items.push({
        key: runKey(startMs, 0),
        text: r.transcript.trim(),
        t0: this.toSourceMs(r.start),
        t1: this.toSourceMs(r.start + r.duration),
        speaker: undefined,
        run: undefined,
      });
    }
    const extra = (it: Item) => ({ t0: it.t0, t1: it.t1, ...(it.speaker !== undefined ? { providerSpeaker: it.speaker } : {}) });

    if (!r.isFinal) {
      for (const it of items) this.segs.interim(it.key, it.text, extra(it));
      this.retractFrom(startMs, items.length, previous);
      if (items.length > 0) this.open.set(startMs, items.length);
      else this.open.delete(startMs);
      return;
    }

    // a final supersedes everything shown for earlier chunks that never got their own final
    for (const [other, count] of [...this.open]) {
      if (other < startMs) {
        this.retractFrom(other, 0, count);
        this.open.delete(other);
      }
    }
    for (const it of items) {
      const words = it.run?.words.map((w) => ({
        text: wordText(w),
        t0: this.toSourceMs(w.start),
        t1: this.toSourceMs(w.end),
        ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
      }));
      const confidence = confidenceOf(it.run?.words.map((w) => w.confidence), runs.length === 1 ? r.confidence : undefined);
      this.segs.final(it.key, it.text, {
        ...extra(it),
        ...(words ? { words } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      });
    }
    this.retractFrom(startMs, items.length, previous);
    this.open.delete(startMs);
    this.shared.ackSample = Math.max(this.shared.ackSample, this.toSourceSample(r.start + r.duration));
  }

  /** Retracts the interim run keys `[from, to)` of the chunk starting at `startMs`. */
  private retractFrom(startMs: number, from: number, to: number): void {
    for (let k = from; k < to; k++) this.segs.retract(runKey(startMs, k));
  }

  // ───────────────────────── teardown ─────────────────────────

  private onClose(ev: CloseEvent): void {
    this.stopKeepAlive();
    this.segs.retractAll();
    this.open.clear();
    for (const w of [...this.closeWaiters]) w();
    if (this.closing) return;
    if (ev.code === 1008 || AUTH_CLOSE_REASON.test(ev.reason)) {
      this.handlers.closed({
        fatal: true,
        error: new SttError('auth', `Deepgram closed the connection (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`, { fatal: true }),
      });
      return;
    }
    this.handlers.closed({
      error: new SttError('connection-closed', `Deepgram closed the connection (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`),
    });
  }

  close(): Promise<void> {
    this.closePromise ??= this.shutdown();
    return this.closePromise;
  }

  private async shutdown(): Promise<void> {
    this.closing = true;
    this.stopKeepAlive();
    if (this.ws.readyState === WS_OPEN) {
      try {
        this.ws.send(CLOSE_STREAM);
        await this.waitForClose();
      } catch {
        /* socket broke while closing: nothing left to flush */
      }
    }
    try {
      this.ws.close(1000);
    } catch {
      /* already closed */
    }
    // whatever the server did not finalize before closing is gone
    this.segs.retractAll();
    this.open.clear();
  }

  private waitForClose(): Promise<void> {
    return new Promise<void>((resolve) => {
      let timer: unknown;
      const done = (): void => {
        this.closeWaiters.delete(done);
        this.cfg.clearT(timer);
        resolve();
      };
      this.closeWaiters.add(done);
      timer = this.cfg.setT(done, this.cfg.closeWaitMs);
    });
  }
}

/** Confidence of a segment: Deepgram's alternative confidence for an undivided chunk, else the mean of the word confidences. */
function confidenceOf(wordConfidences: (number | undefined)[] | undefined, whole: number | undefined): number | undefined {
  if (whole !== undefined) return whole;
  const values = (wordConfidences ?? []).filter((c): c is number => c !== undefined);
  return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;
}

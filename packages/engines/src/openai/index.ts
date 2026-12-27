/**
 * OpenAI Realtime transcription engine (DESIGN §3/§4).
 *
 * One WebSocket per link: `wss://api.openai.com/v1/realtime?intent=transcription`, authenticated through the
 * browser subprotocols `['realtime', 'openai-insecure-api-key.<token>']`. The token is a short-lived client secret
 * minted with the user's key (`authMode: 'ephemeral'`, default; falls back to the key itself when the mint endpoint
 * cannot be reached, e.g. CORS) or the key itself (`'direct'`). The app is BYOK: the key never leaves the device
 * except to OpenAI (or the configured `endpoint`).
 *
 * Audio: 16 kHz app audio → 24 kHz PCM16 (`LinearResampler`) → base64 `input_audio_buffer.append`, batched to 100 ms.
 *
 * - `gpt-live-transcribe` / `gpt-transcribe`: no server VAD. {@link TurnSegmenter} detects turns on the client, only
 *   speech (+ pre-roll + tail) is appended and every turn is committed with `input_audio_buffer.commit`. Deltas
 *   arrive per `item_id` (possibly before `input_audio_buffer.committed`); completions of different items may come
 *   in any order, everything is matched by `item_id`.
 * - legacy `gpt-4o-transcribe` / `gpt-4o-mini-transcribe` (shut down on 2027-02-26): `server_vad`; all audio is
 *   streamed, the server cuts turns, `speech_started/stopped` carry the timing.
 *
 * Resilience (reconnect + ≤10 s replay, rollover before the 60 min session limit, segKey namespacing) comes from
 * `createResilientSession`. A link's `close()` commits an open turn and waits (bounded) for the pending transcripts.
 */
import type { Capability, EnginePricing, EnginePrivacy, JSONSchema, OpenOptions, SttEngine, SttSession } from '../types';
import { platform } from '@dc/platform';
import { SttError } from '../errors';
import { bytesToBase64, floatToPcm16, LinearResampler, pcm16Bytes } from '../pcm';
import { createResilientSession, type Link, type LinkHandlers, type ResilientOptions } from '../resilient';
import { OpenSegments } from '../segments';
import { classifyHandshakeFailure, connectWebSocket, type WebSocketCtor } from '../wsConnect';
import {
  AUTH_MODES,
  buildSessionUpdate,
  classifyClose,
  classifyServerError,
  commitMode,
  DEFAULT_DELAY,
  DEFAULT_ENDPOINT,
  DEFAULT_MODEL,
  DELAYS,
  endpointHost,
  MAX_TURN_SECONDS,
  mintClientSecret,
  MINT_FALLBACK_CODES,
  OPENAI_MODELS,
  OPENAI_SAMPLE_RATE,
  parseConfig,
  parseServerEvent,
  PRICE_PER_MINUTE,
  probeKey,
  realtimeUrl,
  SILENCE_MS,
  type FetchLike,
  type OpenAiConfig,
  type ServerEvent,
} from './protocol';
import { TurnSegmenter, type TurnAction } from './turns';

/**
 * Realtime sessions last at most 60 minutes (https://developers.openai.com/api/docs/guides/realtime-conversations;
 * the transcription guide states no separate limit, so the same limit is assumed). The server then sends
 * `session_expired` and closes the socket. Rolling over 2 min early keeps the 2 s overlap well inside the limit.
 */
export const OPENAI_SESSION_LIMIT_MINUTES = 60;
const ROLLOVER_MINUTES = 58;
/** one `input_audio_buffer.append` carries ~100 ms of 24 kHz audio (the docs' examples use 100–200 ms chunks) */
const APPEND_SAMPLES = 2400;
const SAMPLES_PER_MS = 16;

export type OpenAiDeps = {
  /** WebSocket constructor, default `globalThis.WebSocket` */
  WebSocket?: WebSocketCtor;
  /** HTTP client for the client-secret mint and the key probe, default `platform.http.fetch` */
  fetch?: FetchLike;
  /** rollover threshold override (tests), default 58 */
  rolloverMinutes?: number;
  /** how long `close()` waits for the transcripts of committed turns, default 3500 ms (below the resilient 5 s close bound) */
  flushTimeoutMs?: number;
  /** WebSocket handshake + `session.updated` timeout, default 10 s */
  handshakeTimeoutMs?: number;
  /** passed through to `createResilientSession` (clock, backoff, timers…) */
  resilient?: Partial<Pick<ResilientOptions, 'backoff' | 'now' | 'setTimeoutFn' | 'clearTimeoutFn' | 'random' | 'rolloverOverlapMs' | 'stableMs' | 'closeTimeoutMs' | 'replaySeconds'>>;
};

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    model: {
      type: 'string',
      enum: [...OPENAI_MODELS],
      default: DEFAULT_MODEL,
      title: 'Model',
      titleKey: 'openai:config.model',
      description: 'gpt-live-transcribe streams live text; gpt-transcribe is cheaper but returns text per spoken turn; the gpt-4o models are deprecated.',
      descriptionKey: 'openai:config.modelHint',
    },
    delay: {
      type: 'string',
      enum: [...DELAYS],
      default: DEFAULT_DELAY,
      title: 'Latency vs. accuracy',
      titleKey: 'openai:config.delay',
      description: 'Only for gpt-live-transcribe: higher values wait for more context before showing text.',
      descriptionKey: 'openai:config.delayHint',
    },
    authMode: {
      type: 'string',
      enum: [...AUTH_MODES],
      default: 'ephemeral',
      title: 'Authentication',
      titleKey: 'openai:config.authMode',
      description: 'ephemeral: a short-lived client secret is requested with your key for every connection. direct: your key is used for the connection itself.',
      descriptionKey: 'openai:config.authModeHint',
    },
    silenceMs: {
      type: 'integer',
      minimum: SILENCE_MS.min,
      maximum: SILENCE_MS.max,
      default: SILENCE_MS.default,
      title: 'Pause that ends a turn (ms)',
      titleKey: 'openai:config.silenceMs',
      description: 'How long you have to be silent before the current sentence is finished.',
      descriptionKey: 'openai:config.silenceMsHint',
    },
    maxTurnSeconds: {
      type: 'integer',
      minimum: MAX_TURN_SECONDS.min,
      maximum: MAX_TURN_SECONDS.max,
      default: MAX_TURN_SECONDS.default,
      title: 'Longest turn (seconds)',
      titleKey: 'openai:config.maxTurnSeconds',
      description: 'Very long speech without a pause is cut into turns of this length.',
      descriptionKey: 'openai:config.maxTurnSecondsHint',
    },
    endpoint: {
      type: 'string',
      default: DEFAULT_ENDPOINT,
      title: 'Endpoint',
      titleKey: 'openai:config.endpoint',
      description: 'WebSocket base URL. Change only for a gateway or compatible service.',
      descriptionKey: 'openai:config.endpointHint',
    },
  },
};

/** Same as `parseConfig`, but an invalid endpoint falls back to the default (for the card's price/privacy lines). */
function lenientConfig(raw?: Record<string, unknown>): OpenAiConfig {
  try {
    return parseConfig(raw);
  } catch {
    return parseConfig({ ...raw, endpoint: undefined });
  }
}

export function createOpenAiEngine(deps: OpenAiDeps = {}): SttEngine {
  return {
    id: 'openai',
    label: 'OpenAI Realtime transcription',
    credentialFields: [
      {
        key: 'apiKey',
        kind: 'secret',
        labelKey: 'openai:credentials.apiKey',
        descriptionKey: 'openai:credentials.apiKeyHint',
        placeholder: 'sk-…',
        required: true,
      },
    ],
    loopbackTest: true,
    pricing(config): EnginePricing {
      const cfg = lenientConfig(config);
      return {
        perMinuteUsd: PRICE_PER_MINUTE[cfg.model],
        noteKey: commitMode(cfg.model) === 'client' ? 'openai:pricing.note' : 'openai:pricing.noteLegacy',
      };
    },
    privacy(config): EnginePrivacy {
      const host = endpointHost(lenientConfig(config).endpoint);
      return { key: host === 'api.openai.com' ? 'openai:privacy.default' : 'openai:privacy.custom', params: { host } };
    },
    capabilities(): Capability {
      return {
        streaming: true,
        interim: true,
        // the streaming models return no speaker labels (the diarize model is file-only); attribution is local
        diarization: 'none',
        wordTimestamps: false,
        trackInput: true,
        // OpenAI limits concurrent realtime sessions per usage tier; guests/sources beyond this are refused up front
        maxConcurrentSessions: 8,
        maxSessionMinutes: OPENAI_SESSION_LIMIT_MINUTES,
        auth: ['apiKey'],
        backend: 'never',
        platforms: ['web', 'android', 'ios'],
        offline: false,
        languages: 'dynamic',
      };
    },
    configSchema,
    async open(opts: OpenOptions): Promise<SttSession> {
      const credentials = opts.credentials;
      if (credentials.kind !== 'apiKey' || credentials.apiKey.trim() === '') {
        throw new SttError('no-credentials', 'An OpenAI API key is required', { fatal: true });
      }
      const cfg = parseConfig(opts.config);
      return createResilientSession({
        source: opts.source,
        signal: opts.signal,
        maxSessionMinutes: deps.rolloverMinutes ?? ROLLOVER_MINUTES,
        ...deps.resilient,
        connect: (handlers, ctx) => connectLink(opts, cfg, credentials.apiKey.trim(), deps, handlers, ctx.attempt),
      });
    },
  };
}

/** The shared engine instance; the app registers it with `registerEngine`. */
export const openaiEngine: SttEngine = createOpenAiEngine();

// ───────────────────────── connecting ─────────────────────────

async function connectLink(
  opts: OpenOptions,
  cfg: OpenAiConfig,
  apiKey: string,
  deps: OpenAiDeps,
  handlers: LinkHandlers,
  attempt: number,
): Promise<Link> {
  const fetchFn: FetchLike = deps.fetch ?? ((input, init) => platform.http.fetch(input, init));
  const setT = deps.resilient?.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT = deps.resilient?.clearTimeoutFn ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let token = apiKey;
  if (cfg.authMode === 'ephemeral') {
    try {
      token = await mintClientSecret({ fetch: fetchFn, endpoint: cfg.endpoint, apiKey, model: cfg.model, signal: opts.signal });
    } catch (e) {
      // the key never leaves the device except to OpenAI: if the mint is merely unavailable (CORS, offline gateway) use it directly
      if (!(e instanceof SttError && MINT_FALLBACK_CODES.has(e.code))) throw e;
    }
  }

  let ws: WebSocket;
  try {
    ws = await connectWebSocket(realtimeUrl(cfg.endpoint), ['realtime', `openai-insecure-api-key.${token}`], {
      ...(deps.WebSocket ? { ctor: deps.WebSocket } : {}),
      timeoutMs: deps.handshakeTimeoutMs ?? 10_000,
      signal: opts.signal,
    });
  } catch (err) {
    throw await classifyHandshakeFailure(err, attempt, () => probeKey(fetchFn, cfg.endpoint, apiKey, opts.signal));
  }

  const link = new OpenAiLink(ws, handlers, cfg, opts.language, opts.vocabulary ?? [], {
    flushTimeoutMs: deps.flushTimeoutMs ?? 3500,
    setupTimeoutMs: deps.handshakeTimeoutMs ?? 10_000,
    setT,
    clearT,
  });
  await link.ready();
  return link;
}

// ───────────────────────── link ─────────────────────────

type LinkTimers = {
  flushTimeoutMs: number;
  setupTimeoutMs: number;
  setT: (fn: () => void, ms: number) => unknown;
  clearT: (h: unknown) => void;
};

/** A client-committed turn (client-commit models). */
type TurnMeta = {
  t0Ms: number;
  t1Ms?: number;
  committed: boolean;
  /** audio of this turn is in the provider's buffer */
  appended: boolean;
  itemId?: string;
  done: boolean;
};

type Item = { text: string; done: boolean; turn?: TurnMeta; t0Ms?: number; t1Ms?: number };

const WS_OPEN = 1;
const WS_CONNECTING = 0;

class OpenAiLink implements Link {
  private readonly segs: OpenSegments;
  private readonly clientCommit: boolean;
  private readonly segmenter: TurnSegmenter | undefined;
  private readonly resampler = new LinearResampler(16000, OPENAI_SAMPLE_RATE);
  private readonly items = new Map<string, Item>();
  private turns: TurnMeta[] = [];
  private readonly turnById = new Map<number, TurnMeta>();

  private pending: Float32Array[] = [];
  private pendingSamples = 0;
  /** absolute sample of the first audio sent on this link (server-VAD timeline origin) */
  private baseSample: number | undefined;
  private cursor = 0;
  private speechOpen = false;

  private setup = false;
  private dead = false;
  private closing = false;
  private closePromise: Promise<void> | undefined;
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (e: Error) => void;
  private drainWaiters: (() => void)[] = [];
  private socketClosed: Promise<void>;

  constructor(
    private readonly ws: WebSocket,
    private readonly handlers: LinkHandlers,
    private readonly cfg: OpenAiConfig,
    language: string,
    vocabulary: readonly string[],
    private readonly timers: LinkTimers,
  ) {
    this.segs = new OpenSegments(handlers.emit);
    this.clientCommit = commitMode(cfg.model) === 'client';
    this.segmenter = this.clientCommit ? new TurnSegmenter({ silenceMs: cfg.silenceMs, maxTurnMs: cfg.maxTurnSeconds * 1000 }) : undefined;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyPromise.catch(() => undefined);
    this.socketClosed = new Promise<void>((resolve) => ws.addEventListener('close', () => resolve(), { once: true }));

    ws.addEventListener('message', (e: MessageEvent) => this.onMessage(e.data));
    ws.addEventListener('close', (e: CloseEvent) => this.onSocketClose(e));
    ws.send(JSON.stringify(buildSessionUpdate(cfg, language, vocabulary)));
  }

  /** Resolves when the provider acknowledged `session.update`; rejects (and closes the socket) otherwise. */
  async ready(): Promise<void> {
    const timer = this.timers.setT(() => this.rejectReady(new SttError('connect-failed', 'The session was not acknowledged in time')), this.timers.setupTimeoutMs);
    try {
      await this.readyPromise;
    } catch (e) {
      this.dead = true;
      try {
        this.ws.close();
      } catch {
        /* already closed */
      }
      throw e;
    } finally {
      this.timers.clearT(timer);
    }
  }

  // ───────────────────────── audio in ─────────────────────────

  send(pcm: Float32Array, startSample?: number): void {
    if (this.dead || this.closing) return;
    const start = startSample ?? this.cursor;
    this.cursor = start + pcm.length;
    if (this.baseSample === undefined) this.baseSample = start;
    if (this.segmenter) {
      this.apply(this.segmenter.push(pcm, start));
    } else {
      this.queue(pcm);
    }
  }

  private apply(actions: TurnAction[]): void {
    for (const a of actions) {
      switch (a.kind) {
        case 'start': {
          const turn: TurnMeta = { t0Ms: Math.round(a.startSample / SAMPLES_PER_MS), committed: false, appended: false, done: false };
          this.turns.push(turn);
          this.turnById.set(a.turn, turn);
          this.resampler.reset();
          break;
        }
        case 'audio': {
          const turn = this.turnById.get(a.turn);
          if (turn) turn.appended = true;
          this.queue(a.pcm);
          break;
        }
        case 'commit': {
          const turn = this.turnById.get(a.turn);
          this.turnById.delete(a.turn);
          if (!turn) break;
          this.flushAudio();
          turn.t0Ms = Math.round(a.t0Sample / SAMPLES_PER_MS);
          turn.t1Ms = Math.round(a.t1Sample / SAMPLES_PER_MS);
          turn.committed = true;
          this.sendJson({ type: 'input_audio_buffer.commit' });
          break;
        }
        case 'discard': {
          const turn = this.turnById.get(a.turn);
          this.turnById.delete(a.turn);
          this.pending = [];
          this.pendingSamples = 0;
          if (!turn) break;
          if (turn.appended) this.sendJson({ type: 'input_audio_buffer.clear' });
          if (turn.itemId) this.segs.retract(turn.itemId);
          this.finishTurn(turn);
          break;
        }
      }
    }
  }

  /** Resamples to 24 kHz and batches ~100 ms per `append`. `pcm` may be a view that is only valid now. */
  private queue(pcm: Float32Array): void {
    const up = this.resampler.process(pcm);
    if (up.length === 0) return;
    this.pending.push(up);
    this.pendingSamples += up.length;
    if (this.pendingSamples >= APPEND_SAMPLES) this.flushAudio();
  }

  private flushAudio(): void {
    if (this.pendingSamples === 0) return;
    const all = new Float32Array(this.pendingSamples);
    let o = 0;
    for (const p of this.pending) {
      all.set(p, o);
      o += p.length;
    }
    this.pending = [];
    this.pendingSamples = 0;
    this.sendJson({ type: 'input_audio_buffer.append', audio: bytesToBase64(pcm16Bytes(floatToPcm16(all))) });
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws.readyState === WS_OPEN) this.ws.send(JSON.stringify(payload));
  }

  // ───────────────────────── events in ─────────────────────────

  private onMessage(data: unknown): void {
    const ev = parseServerEvent(data);
    if (!ev) return;
    switch (ev.type) {
      case 'session.updated':
        if (!this.setup) {
          this.setup = true;
          this.resolveReady();
        }
        break;
      case 'committed':
        this.item(ev.itemId, true);
        break;
      case 'delta':
        this.onDelta(ev.itemId, ev.delta);
        break;
      case 'completed':
        this.onCompleted(ev.itemId, ev.transcript);
        break;
      case 'failed':
        this.onFailed(ev);
        break;
      case 'speech.started':
        this.onSpeechStarted(ev);
        break;
      case 'speech.stopped':
        this.onSpeechStopped(ev);
        break;
      case 'error':
        this.onProviderError(ev);
        break;
      default:
        break;
    }
  }

  /** Item for `itemId`; client-commit items bind to the oldest turn that has no item yet (`committedOnly`: only committed ones). */
  private item(itemId: string, committedOnly = false): Item {
    let item = this.items.get(itemId);
    if (!item) {
      item = { text: '', done: false };
      this.items.set(itemId, item);
    }
    if (!item.turn && this.clientCommit) {
      const turn = this.turns.find((t) => t.itemId === undefined && !t.done && (!committedOnly || t.committed));
      if (turn) {
        turn.itemId = itemId;
        item.turn = turn;
      }
    }
    return item;
  }

  private times(item: Item, withEnd: boolean): { t0?: number; t1?: number } {
    const t0 = item.turn?.t0Ms ?? item.t0Ms;
    const t1 = item.turn?.t1Ms ?? item.t1Ms;
    return { ...(t0 !== undefined ? { t0 } : {}), ...(withEnd && t1 !== undefined ? { t1 } : {}) };
  }

  private onDelta(itemId: string, delta: string): void {
    const item = this.item(itemId);
    if (item.done) return;
    item.text += delta;
    if (item.text.trim() !== '') this.segs.interim(itemId, item.text, this.times(item, false));
  }

  private onCompleted(itemId: string, transcript: string): void {
    const item = this.item(itemId, true);
    if (item.done) return;
    this.segs.final(itemId, transcript.trim(), this.times(item, true));
    this.finishItem(item);
  }

  private onFailed(ev: Extract<ServerEvent, { type: 'failed' }>): void {
    const item = this.item(ev.itemId, true);
    if (item.done) return;
    this.segs.retract(ev.itemId);
    this.finishItem(item);
    this.handlers.emit({
      type: 'error',
      fatal: false,
      code: 'transcription-failed',
      message: ev.error.message ?? ev.error.code ?? 'The transcription of an audio turn failed',
    });
  }

  private onSpeechStarted(ev: Extract<ServerEvent, { type: 'speech.started' }>): void {
    this.speechOpen = true;
    if (this.clientCommit || !ev.itemId) return;
    const item = this.item(ev.itemId);
    if (ev.audioStartMs !== undefined) item.t0Ms = this.sourceMs(ev.audioStartMs);
  }

  private onSpeechStopped(ev: Extract<ServerEvent, { type: 'speech.stopped' }>): void {
    this.speechOpen = false;
    if (this.clientCommit || !ev.itemId) return;
    const item = this.item(ev.itemId);
    if (ev.audioEndMs !== undefined) item.t1Ms = this.sourceMs(ev.audioEndMs);
  }

  /** Provider session time (ms of audio appended on this link) → source timeline. */
  private sourceMs(sessionMs: number): number {
    return Math.round((this.baseSample ?? 0) / SAMPLES_PER_MS + sessionMs);
  }

  private onProviderError(ev: Extract<ServerEvent, { type: 'error' }>): void {
    const verdict = classifyServerError(ev.error, !this.setup);
    const message = ev.error.message ?? ev.error.code ?? 'OpenAI reported an error';
    switch (verdict.action) {
      case 'ignore': {
        // a commit of an (almost) empty buffer: the oldest committed turn without an item will never be transcribed
        const turn = this.turns.find((t) => t.committed && !t.done && t.itemId === undefined);
        if (turn) this.finishTurn(turn);
        return;
      }
      case 'fatal': {
        const err = new SttError(verdict.code, message, { fatal: true });
        if (!this.setup) this.rejectReady(err);
        else this.handlers.emit({ type: 'error', fatal: true, code: verdict.code, message });
        return;
      }
      case 'reconnect': {
        const err = new SttError(verdict.code, message);
        if (!this.setup) {
          this.rejectReady(err);
          return;
        }
        this.dropLink(err);
        return;
      }
      case 'notify':
        this.handlers.emit({ type: 'error', fatal: false, code: verdict.code, message });
        return;
    }
  }

  /** The session cannot continue: tell the resilient layer (it reconnects and replays) and close the socket. */
  private dropLink(error: SttError): void {
    if (this.dead) return;
    this.dead = true;
    this.segs.retractAll();
    this.wakeDrain();
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
    this.handlers.closed({ error, fatal: error.fatal });
  }

  private onSocketClose(e: CloseEvent): void {
    const wasDead = this.dead;
    this.dead = true;
    this.segs.retractAll();
    this.wakeDrain();
    if (!this.setup) {
      this.rejectReady(new SttError('connect-failed', `The connection closed during setup (code ${e.code})`));
      return;
    }
    if (wasDead || this.closing) return;
    const verdict = classifyClose(e.code);
    const error = new SttError(verdict?.code ?? 'connection-closed', `The connection closed (code ${e.code}${e.reason ? `: ${e.reason}` : ''})`, {
      fatal: verdict?.fatal ?? false,
    });
    this.handlers.closed({ error, fatal: error.fatal });
  }

  // ───────────────────────── completion bookkeeping ─────────────────────────

  private finishItem(item: Item): void {
    item.done = true;
    item.text = '';
    if (item.turn) this.finishTurn(item.turn);
    this.wakeDrain();
  }

  private finishTurn(turn: TurnMeta): void {
    turn.done = true;
    this.turns = this.turns.filter((t) => t !== turn);
    this.wakeDrain();
  }

  /** Whether committed audio is still waiting for its transcript. */
  private get outstanding(): boolean {
    if (this.clientCommit) return this.turns.some((t) => t.committed && !t.done);
    for (const item of this.items.values()) if (!item.done) return true;
    return false;
  }

  private wakeDrain(): void {
    if (this.outstanding && !this.dead) return;
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const w of waiters) w();
  }

  // ───────────────────────── close ─────────────────────────

  /** Commits an open turn, waits (bounded) for the pending transcripts, then closes the socket. */
  close(): Promise<void> {
    this.closePromise ??= this.shutdown();
    return this.closePromise;
  }

  private async shutdown(): Promise<void> {
    this.closing = true;
    if (!this.dead) {
      this.flushInput();
      await this.drain();
    }
    if (this.ws.readyState === WS_OPEN || this.ws.readyState === WS_CONNECTING) {
      try {
        this.ws.close(1000);
      } catch {
        /* already closed */
      }
    }
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = this.timers.setT(resolve, 2000);
    });
    await Promise.race([this.socketClosed, timeout]);
    this.timers.clearT(timer);
    this.segs.retractAll();
  }

  private flushInput(): void {
    if (this.segmenter) this.apply(this.segmenter.flush());
    this.flushAudio();
    // server VAD: speech that has not ended yet is committed by hand so that it is transcribed
    if (!this.clientCommit && this.speechOpen && this.baseSample !== undefined) this.sendJson({ type: 'input_audio_buffer.commit' });
  }

  private drain(): Promise<void> {
    if (!this.outstanding) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let timer: unknown;
      const done = () => {
        this.timers.clearT(timer);
        resolve();
      };
      timer = this.timers.setT(() => {
        this.drainWaiters = this.drainWaiters.filter((w) => w !== done);
        resolve();
      }, this.timers.flushTimeoutMs);
      this.drainWaiters.push(done);
    });
  }
}


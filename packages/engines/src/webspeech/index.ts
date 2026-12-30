/**
 * Web Speech API engine (DESIGN §4 notes, §13).
 *
 * Chrome ends a recognition run after silence or roughly a minute, so each run uses a fresh recognizer that is
 * restarted from the `end` event. `start(track)` (Chrome/Edge ≥135 desktop) is used with a *cloned* track for
 * guest/tab sources and is never called with `undefined`.
 *
 * Silent-failure ladder: a recognizer can be accepted and still hear nothing (`start(track)` on some builds; Android
 * Chrome while our own getUserMedia capture holds the microphone). When our level meter shows speech but no result
 * arrives, the session steps down: track input → default microphone → default microphone with our capture released
 * (`OpenOptions.releaseSource`; level gauge and speaker recognition stop). If that also yields nothing it reports a
 * non-fatal, localized `webspeech-no-text` notice instead of staying silent.
 */
import { getRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { AsyncChannel } from '../channel';
import { SttError, toError } from '../errors';
import type { Capability, JSONSchema, OpenOptions, SttEngine, SttEvent, SttSession } from '../types';

// ───────────────────────── minimal DOM typings (lib.dom has none for these) ─────────────────────────

type SpeechAlternative = { transcript: string; confidence: number };
type SpeechResult = { readonly isFinal: boolean; readonly length: number; [index: number]: SpeechAlternative | undefined };
type SpeechResultEvent = Event & {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: SpeechResult | undefined };
};
type SpeechErrorEvent = Event & { readonly error: string; readonly message?: string };

type Recognizer = EventTarget & {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  phrases?: unknown;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
};

type LocalOptions = { langs: string[]; processLocally: true };
type RecognizerCtor = {
  new (): Recognizer;
  available?(options: LocalOptions): Promise<string>;
  install?(options: LocalOptions): Promise<boolean | void>;
};
type PhraseCtor = new (phrase: string, boost: number) => unknown;

function recognizerCtor(): RecognizerCtor | undefined {
  const g = globalThis as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition;
}

// ───────────────────────── on-device language packs ─────────────────────────

export type WebSpeechLocalAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'unsupported';

/** On-device recognition language packs (Chrome ≥139 desktop). */
export const webSpeechLocal = {
  async availability(lang: string): Promise<WebSpeechLocalAvailability> {
    const SR = recognizerCtor();
    if (!SR || typeof SR.available !== 'function') return 'unsupported';
    let status: string;
    try {
      status = await SR.available({ langs: [lang], processLocally: true });
    } catch {
      // e.g. blocked by the `on-device-speech-recognition` permissions policy
      return 'unsupported';
    }
    return status === 'available' || status === 'downloadable' || status === 'downloading' ? status : 'unavailable';
  },

  /** Downloads the language pack. May need a user gesture. Rejects with `SttError` (`on-device-unsupported` / `language-not-installed`). */
  async install(lang: string): Promise<void> {
    const SR = recognizerCtor();
    if (!SR || typeof SR.install !== 'function') {
      throw new SttError('on-device-unsupported', 'On-device speech recognition is not supported by this browser');
    }
    let ok: boolean | void;
    try {
      ok = await SR.install({ langs: [lang], processLocally: true });
    } catch (e) {
      throw new SttError('language-not-installed', `Could not install the on-device language pack for ${lang}`, { cause: e });
    }
    if (ok === false) {
      throw new SttError('language-not-installed', `Could not install the on-device language pack for ${lang}`);
    }
  },
};

// ───────────────────────── engine ─────────────────────────

const FATAL_ERRORS = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'bad-grammar']);
const PHRASE_BOOST = 3;
const MAX_PHRASES = 100;
const RESTART_MIN_MS = 150;
const RESTART_MAX_MS = 2000;
const QUICK_END_MS = 1000;
const NETWORK_MIN_MS = 1000;
const NETWORK_MAX_MS = 15000;
/** level frames are 20 ms; frames at/above this rms count as speech for the watchdog (same threshold as the latency estimate) */
const WATCHDOG_RMS = 0.02;
const WATCHDOG_FRAME_MS = 20;
/** accumulated speech without any recognition result before stepping down */
const WATCHDOG_SPEECH_MS = 5000;
/** consecutive `no-speech` runs without any result before telling the user, once the mic is released (no level data) */
const NO_SPEECH_RUNS_LIMIT = 3;

export type WebSpeechDeps = {
  /** default `getRuntimeEnv` */
  env?: () => RuntimeEnv;
  /** monotonic ms clock, default `performance.now` */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
};

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    processLocally: {
      type: 'boolean',
      default: false,
      title: 'Process on this device',
      titleKey: 'engines:webspeech.config.processLocally',
      description: 'Keep audio on this device (needs a downloaded language pack; only some browsers support it).',
      descriptionKey: 'engines:webspeech.config.processLocallyHint',
    },
    useTrackInput: {
      type: 'boolean',
      default: true,
      title: 'Pass the selected audio source to the recognizer',
      titleKey: 'engines:webspeech.config.useTrackInput',
      description: 'Recognize the chosen microphone/track instead of the browser default when supported.',
      descriptionKey: 'engines:webspeech.config.useTrackInputHint',
    },
  },
};

export function createWebSpeechEngine(deps: WebSpeechDeps = {}): SttEngine {
  const getEnv = deps.env ?? getRuntimeEnv;

  function capabilities(env: RuntimeEnv, config?: Record<string, unknown>): Capability {
    const trackInput = env.speechRecognition.trackInput;
    return {
      streaming: true,
      interim: true,
      diarization: 'none',
      wordTimestamps: false,
      trackInput,
      timeBase: 'open',
      // without start(track) only the default microphone can be recognized → no guests
      maxConcurrentSessions: trackInput ? 2 : 1,
      auth: ['none'],
      backend: 'never',
      platforms: ['web', 'android', 'ios'],
      offline: !!(config?.processLocally && env.speechRecognition.onDevice),
      languages: 'dynamic',
    };
  }

  return {
    id: 'webspeech',
    label: 'Web Speech API',
    privacyKey: 'webspeech.privacy',
    capabilities,
    unavailableReason(env) {
      if (env.speechRecognition.supported) return undefined;
      return { code: 'unsupported', message: 'This browser does not provide the Web Speech API (SpeechRecognition).' };
    },
    configSchema,
    async open(opts: OpenOptions): Promise<SttSession> {
      const SR = recognizerCtor();
      if (!SR) throw new SttError('unsupported', 'This browser does not provide the Web Speech API (SpeechRecognition).');
      const env = getEnv();
      const cfg = opts.config ?? {};
      const processLocally = cfg.processLocally === true;
      const trackInput = capabilities(env, cfg).trackInput;
      if (!trackInput && opts.source.kind !== 'mic') {
        // start() can only listen to the default microphone; captioning it as a guest/tab/playback source would be wrong
        throw new SttError('track-input-unsupported', 'This browser can only recognize the default microphone');
      }
      if (processLocally) await ensureLocalLanguage(SR, opts.language);
      const session = new WebSpeechSession(SR, opts, {
        processLocally,
        useTrack: trackInput && cfg.useTrackInput !== false && !!opts.source.track,
        now: deps.now ?? (() => performance.now()),
        setT: deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms)),
        clearT: deps.clearTimeoutFn ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      });
      session.start();
      return session;
    },
  };
}

/** The shared engine instance; the app registers it with `registerEngine`. */
export const webSpeechEngine: SttEngine = createWebSpeechEngine();

async function ensureLocalLanguage(SR: RecognizerCtor, lang: string): Promise<void> {
  if (typeof SR.available !== 'function') {
    throw new SttError('on-device-unsupported', 'On-device speech recognition is not supported by this browser');
  }
  const options: LocalOptions = { langs: [lang], processLocally: true };
  let status = await SR.available(options);
  if (status === 'downloadable' || status === 'downloading') {
    await webSpeechLocal.install(lang);
    status = await SR.available(options);
  }
  if (status !== 'available') {
    throw new SttError('language-not-installed', `The on-device language pack for ${lang} is not installed`);
  }
}

type StatusState = Extract<SttEvent, { type: 'status' }>['state'];

type SessionConfig = {
  processLocally: boolean;
  useTrack: boolean;
  now: () => number;
  setT: (fn: () => void, ms: number) => unknown;
  clearT: (h: unknown) => void;
};

type OpenSegment = { segKey: string; t0: number; text: string };

class WebSpeechSession implements SttSession {
  readonly events: AsyncIterable<SttEvent>;

  private readonly channel = new AsyncChannel<SttEvent>();
  private readonly openedAt: number;
  private closed = false;
  private rec: Recognizer | undefined;
  private clone: MediaStreamTrack | undefined;
  private runIndex = -1;
  private runStartedAt = 0;
  private gotResult = false;
  private live = false;
  private status: StatusState = 'connecting';
  private restartDelay = RESTART_MIN_MS;
  private networkDelay = NETWORK_MIN_MS;
  private networkError = false;
  private stage: 'track' | 'default' | 'released';
  private everResult = false;
  private speechMs = 0;
  private noSpeechRuns = 0;
  private unwatch: (() => void) | undefined;
  /** non-fatal notice (error code) re-announced whenever the session goes live, so status changes don't wipe it */
  private notice: string | undefined;
  private escalating = false;
  private phrasesDisabled = false;
  private timer: unknown;
  /** interim (not yet final) results of the current run by result index */
  private readonly openSegments = new Map<number, OpenSegment>();
  /** cleared for the rest of the session when `start(track)` proves unsupported */
  private useTrack: boolean;

  private readonly onAbort = (): void => {
    void this.close();
  };

  constructor(
    private readonly SR: RecognizerCtor,
    private readonly opts: OpenOptions,
    private readonly cfg: SessionConfig,
  ) {
    this.events = this.channel;
    this.openedAt = cfg.now();
    this.useTrack = cfg.useTrack;
    this.stage = opts.source.ended ? 'released' : cfg.useTrack ? 'track' : 'default';
  }

  start(): void {
    this.channel.push({ type: 'status', state: 'connecting' });
    if (this.opts.signal.aborted) {
      void this.close();
      return;
    }
    this.opts.signal.addEventListener('abort', this.onAbort, { once: true });
    this.watchLevel();
    this.startRun();
  }

  close(): Promise<void> {
    this.finish();
    return Promise.resolve();
  }

  private ms(): number {
    return Math.round(this.cfg.now() - this.openedAt);
  }

  private setStatus(state: StatusState): void {
    if (this.status === state) return;
    this.status = state;
    this.channel.push({ type: 'status', state });
  }

  // ───────────────────────── silent-failure watchdog ─────────────────────────

  private watchLevel(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    if (this.stage === 'released' || this.everResult) return;
    this.speechMs = 0;
    this.unwatch = this.opts.source.onLevel?.((l) => {
      if (this.closed || this.escalating || this.everResult || this.status !== 'live' || l.rms < WATCHDOG_RMS) return;
      this.speechMs += WATCHDOG_FRAME_MS;
      if (this.speechMs >= WATCHDOG_SPEECH_MS) void this.escalate();
    });
  }

  private announce(code: string): void {
    this.notice = code;
    this.channel.push({ type: 'error', fatal: false, message: code, code });
  }

  /** One step down the ladder (see file header). */
  private async escalate(): Promise<void> {
    this.escalating = true;
    try {
      this.unwatch?.();
      this.unwatch = undefined;
      const isMic = this.opts.source.kind === 'mic';
      if (this.stage === 'track' && isMic) {
        this.stage = 'default';
        this.useTrack = false;
      } else if (this.stage !== 'released' && isMic && this.opts.releaseSource) {
        await this.opts.releaseSource();
        if (this.closed) return;
        this.stage = 'released';
        this.notice = 'webspeech-mic-released';
      } else {
        // guest/tab sources can't fall back to the default mic, and nothing else is left to try
        this.stage = 'released';
        this.announce('webspeech-no-text');
        return;
      }
      this.restartNow();
      this.watchLevel();
    } finally {
      this.escalating = false;
    }
  }

  /** Drops the current recognizer without waiting for its `end` event and starts a fresh run. */
  private restartNow(): void {
    const old = this.rec;
    this.rec = undefined;
    this.live = false;
    try {
      old?.abort();
    } catch {
      // already stopped
    }
    this.finalizeOpen();
    this.startRun();
  }

  // ───────────────────────── runs ─────────────────────────

  private createRecognizer(): Recognizer {
    const rec = new this.SR();
    rec.lang = this.opts.language;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    if (this.cfg.processLocally) {
      if (!('processLocally' in rec)) {
        throw new SttError('on-device-unsupported', 'On-device speech recognition is not supported by this browser', { fatal: true });
      }
      rec.processLocally = true;
    }
    this.applyPhrases(rec);
    for (const type of ['start', 'audiostart', 'result', 'error', 'end'] as const) {
      rec.addEventListener(type, (ev) => this.onEvent(rec, type, ev));
    }
    return rec;
  }

  private applyPhrases(rec: Recognizer): void {
    const terms = this.opts.vocabulary?.slice(0, MAX_PHRASES);
    const Phrase = (globalThis as { SpeechRecognitionPhrase?: PhraseCtor }).SpeechRecognitionPhrase;
    if (!terms?.length || this.phrasesDisabled || typeof Phrase !== 'function' || !('phrases' in rec)) return;
    try {
      rec.phrases = terms.map((t) => new Phrase(t, PHRASE_BOOST));
    } catch {
      // contextual biasing is best-effort; recognition works without it
    }
  }

  private startRun(): void {
    this.clearTimer();
    this.stopClone();
    this.runIndex++;
    this.runStartedAt = this.cfg.now();
    this.gotResult = false;
    this.networkError = false;
    let rec: Recognizer;
    try {
      rec = this.createRecognizer();
    } catch (e) {
      this.fail(e);
      return;
    }
    this.rec = rec;
    try {
      this.startRecognizer(rec);
    } catch (e) {
      if (e instanceof SttError && e.fatal) {
        this.fail(e);
        return;
      }
      // could not start (e.g. previous run still winding down): report and retry with growing delay
      this.rec = undefined;
      this.channel.push({ type: 'error', fatal: false, message: toError(e).message, code: 'start-failed' });
      this.scheduleRestart(false);
    }
  }

  private startRecognizer(rec: Recognizer): void {
    const track = this.useTrack ? this.opts.source.track : undefined;
    if (!track) {
      rec.start();
      return;
    }
    const clone = track.clone();
    try {
      rec.start(clone);
      this.clone = clone;
    } catch (e) {
      clone.stop();
      const name = (e as { name?: string } | null)?.name;
      if (!(e instanceof TypeError || name === 'TypeError' || name === 'InvalidStateError')) throw e;
      if (this.opts.source.kind !== 'mic') {
        throw new SttError('track-input-unsupported', 'This browser cannot recognize this audio source', { fatal: true, cause: e });
      }
      // start(track) is not really supported: stick to the default microphone for the rest of the session
      this.useTrack = false;
      rec.start();
    }
  }

  private stopClone(): void {
    this.clone?.stop();
    this.clone = undefined;
  }

  private scheduleRestart(quickEnd: boolean): void {
    if (this.closed) return;
    let delay: number;
    if (this.networkError) {
      delay = this.networkDelay;
      this.networkDelay = Math.min(NETWORK_MAX_MS, this.networkDelay * 2);
    } else if (quickEnd) {
      delay = this.restartDelay;
      this.restartDelay = Math.min(RESTART_MAX_MS, this.restartDelay * 2);
    } else {
      delay = RESTART_MIN_MS;
      this.restartDelay = RESTART_MIN_MS;
    }
    this.live = false;
    this.setStatus('reconnecting');
    this.clearTimer();
    this.timer = this.cfg.setT(() => {
      this.timer = undefined;
      if (!this.closed) this.startRun();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.cfg.clearT(this.timer);
    this.timer = undefined;
  }

  // ───────────────────────── recognizer events ─────────────────────────

  private onEvent(rec: Recognizer, type: 'start' | 'audiostart' | 'result' | 'error' | 'end', ev: Event): void {
    if (this.closed || rec !== this.rec) return;
    switch (type) {
      case 'start':
      case 'audiostart':
        if (!this.live) {
          this.live = true;
          this.setStatus('live');
          if (this.notice) this.channel.push({ type: 'error', fatal: false, message: this.notice, code: this.notice });
        }
        return;
      case 'result':
        this.onResult(ev as SpeechResultEvent);
        return;
      case 'error':
        this.onError(ev as SpeechErrorEvent);
        return;
      case 'end':
        this.onEnd();
        return;
    }
  }

  private onResult(ev: SpeechResultEvent): void {
    this.gotResult = true;
    this.everResult = true;
    this.noSpeechRuns = 0;
    this.speechMs = 0;
    this.notice = undefined;
    this.unwatch?.();
    this.unwatch = undefined;
    this.restartDelay = RESTART_MIN_MS;
    this.networkDelay = NETWORK_MIN_MS;
    if (!this.live) {
      this.live = true;
      this.setStatus('live');
    }
    const now = this.ms();
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const result = ev.results[i];
      const alt = result?.[0];
      const text = alt?.transcript.trim() ?? '';
      const known = this.openSegments.get(i);
      if (!result || !text) {
        if (result?.isFinal) this.openSegments.delete(i);
        continue;
      }
      const segKey = known?.segKey ?? `ws${this.runIndex}-${i}`;
      const t0 = known?.t0 ?? now;
      if (result.isFinal) {
        this.openSegments.delete(i);
        const c = alt!.confidence;
        // browsers report 0 when they have no confidence information
        this.channel.push({ type: 'final', segKey, text, t0, t1: now, confidence: Number.isFinite(c) && c > 0 ? c : undefined });
      } else if (known?.text !== text) {
        this.openSegments.set(i, { segKey, t0, text });
        this.channel.push({ type: 'interim', segKey, text, t0, t1: now });
      }
    }
  }

  private onError(ev: SpeechErrorEvent): void {
    const code = ev.error;
    if (code === 'no-speech' && this.stage === 'released' && !this.everResult && ++this.noSpeechRuns === NO_SPEECH_RUNS_LIMIT) {
      // no level data anymore, so silence can't be told from a deaf recognizer: say so once
      this.announce('webspeech-no-text');
    }
    if (code === 'no-speech' || code === 'aborted') return;
    if (code === 'network') {
      this.networkError = true;
      this.live = false;
      this.setStatus('reconnecting');
      return;
    }
    if (code === 'phrases-not-supported') {
      this.phrasesDisabled = true;
      return;
    }
    if (FATAL_ERRORS.has(code)) {
      this.fail(new SttError(code, ev.message || `Speech recognition error: ${code}`, { fatal: true }));
      return;
    }
    this.channel.push({ type: 'error', fatal: false, message: ev.message || `Speech recognition error: ${code}`, code });
  }

  private onEnd(): void {
    this.finalizeOpen();
    this.stopClone();
    this.rec = undefined;
    const quick = !this.gotResult && this.cfg.now() - this.runStartedAt < QUICK_END_MS;
    this.scheduleRestart(quick);
  }

  /** Emits every interim that never got its final as a final result (confidence unknown). */
  private finalizeOpen(): void {
    if (this.openSegments.size === 0) return;
    const now = this.ms();
    for (const seg of this.openSegments.values()) {
      this.channel.push({ type: 'final', segKey: seg.segKey, text: seg.text, t0: seg.t0, t1: now });
    }
    this.openSegments.clear();
  }

  // ───────────────────────── teardown ─────────────────────────

  private fail(e: unknown): void {
    const err = toError(e);
    this.finalizeOpen();
    this.channel.push({ type: 'error', fatal: true, message: err.message, code: (err as { code?: string }).code });
    void this.close();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.unwatch?.();
    this.unwatch = undefined;
    this.opts.signal.removeEventListener('abort', this.onAbort);
    const rec = this.rec;
    this.rec = undefined;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // already stopped
      }
    }
    this.stopClone();
    this.finalizeOpen();
    this.status = 'closed';
    this.channel.push({ type: 'status', state: 'closed' });
    this.channel.close();
  }
}

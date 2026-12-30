import { newId, getRuntimeEnv, type Participant, type Segment, type Session, type Source, type SourceKind } from '@dc/core';
import { createMicSource, type AudioSourceHandle } from '@dc/audio';
import { createAttributor, type Attributor } from '@dc/analysis';
import { buildVocabulary, getEngine, type SttEngine, type SttEvent, type SttSession } from '@dc/engines';
import { SessionRecorder, VaultError, getCredential, settingsStore, transcriptStore } from '@dc/store';
import { BillingMeter, addToLedger, effectiveRate, isPaidEngine } from './billing';
import { sessionHooks } from './hooks';
import { sessionStatusStore, resetSessionStatus, type SourceState } from './status';
import { i18next } from '../i18n';
import { primaryParticipantId } from '../state/roster';

export class CaptureError extends Error {
  constructor(public code: string, message: string, public scope: 'audio' | 'engine' = 'engine') {
    super(message);
    this.name = 'CaptureError';
  }
}

export type StartSessionOptions = {
  engineId: string;
  /** BCP-47 speech language for this session */
  language: string;
  title: string;
  participants: Participant[];
  presetId: string;
  /** localized label of the main microphone source */
  micLabel: string;
};

export type AddSourceOptions = { participantId?: string; label?: string };

/** A transcription event about to enter the transcript (times: ms since session start, on the source's capture clock). */
export type SegmentGateEvent = { sourceId: string; segId: string; text: string; final: boolean; t0: number; t1: number };
/**
 * Veto hook for text events, run in arrival order per source before attribution. Resolve `false` to drop the event
 * (cross-talk duplicates from guest phones, DESIGN §5.7). Async gates delay only the source they hold.
 */
export type SegmentGate = (e: SegmentGateEvent) => boolean | Promise<boolean>;

type SourceRuntime = {
  source: Source;
  handle: AudioSourceHandle;
  engineSession?: SttSession;
  pump?: Promise<void>;
  /** serialises async attributors so segment order is preserved */
  chain: Promise<void>;
  seen: Set<string>;
  /** epoch ms of sample 0 of the audio handle (when the source's first audio was captured) */
  originMs: number;
  /** epoch ms that engine event times (`ev.t0`) are relative to */
  engineOriginMs: number;
  onsetAt?: number;
  quietSince?: number;
  unsubLevel: () => void;
  /** USD per audio minute this source's engine session is billed at (captured when the session opens); `undefined` = unknown */
  rate?: number;
};

/** Lets a feature put a filter in front of the audio an engine hears (cross-talk gating). */
export type EngineInputWrapper = (handle: AudioSourceHandle) => AudioSourceHandle;

let engineInput: EngineInputWrapper | undefined;
/** Installs the filter that sits between every source and its engine session (one owner: the guests feature). */
export const setEngineInputWrapper = (wrap: EngineInputWrapper | undefined): void => {
  engineInput = wrap;
};

let active: CaptionSession | undefined;
export const getActiveSession = (): CaptionSession | undefined => active;

/** Speech onset detection from the level meter, used only for the latency estimate shown in the top bar. */
const SPEECH_RMS = 0.02;
const QUIET_MS = 700;

/**
 * One captioning run: owns audio sources, one engine session per source, the attributor, the transcript store
 * wiring and crash-recovery persistence. Later phases attach to it via `registerSessionHook`.
 */
export class CaptionSession {
  readonly abort = new AbortController();
  readonly engine: SttEngine;
  attributor: Attributor;
  private sources = new Map<string, SourceRuntime>();
  private cleanups: (() => void | Promise<void>)[] = [];
  private stopCbs: (() => void)[] = [];
  private recorder: SessionRecorder;
  private paused = false;
  private stopped = false;
  private latencyEma: number | undefined;
  private gates = new Set<SegmentGate>();
  /** billed provider time of every engine session (estimate, see `BillingMeter`) */
  readonly meter = new BillingMeter();
  /** segments retracted while their append was still in flight */
  private retracted = new Set<string>();

  private constructor(
    readonly session: Session,
    engine: SttEngine,
    private opts: StartSessionOptions,
  ) {
    this.engine = engine;
    this.recorder = new SessionRecorder(transcriptStore);
    this.attributor = createAttributor({
      sessionId: session.id,
      participants: opts.participants,
      primaryParticipantId: primaryParticipantId(opts.participants),
    });
  }

  static async start(opts: StartSessionOptions): Promise<CaptionSession> {
    if (active) await active.stop();
    const engine = getEngine(opts.engineId);
    if (!engine) throw new CaptureError('unknownEngine', `unknown engine ${opts.engineId}`);
    const session: Session = {
      id: newId('s_'),
      title: opts.title,
      startedAt: Date.now(),
      language: opts.language,
      engineId: opts.engineId,
      engineConfigRef: opts.engineId,
      presetId: opts.presetId,
      participantIds: opts.participants.map((p) => p.id),
    };
    const cs = new CaptionSession(session, engine, opts);
    active = cs;
    sessionStatusStore.setState({
      phase: 'starting',
      sessionId: session.id,
      engineId: opts.engineId,
      language: opts.language,
      startedAt: session.startedAt,
      sources: {},
      latencyMs: undefined,
      error: undefined,
    }, true);
    transcriptStore.getState().beginSession(session, opts.participants, []);
    try {
      const { audio } = settingsStore.getState();
      let handle: AudioSourceHandle;
      try {
        handle = await createMicSource({
          deviceId: audio.deviceId,
          echoCancellation: audio.echoCancellation,
          noiseSuppression: audio.noiseSuppression,
          autoGainControl: audio.autoGainControl,
          label: opts.micLabel,
        });
      } catch (e) {
        const code = (e as { code?: string }).code ?? 'unsupported';
        throw new CaptureError(code, (e as Error).message, 'audio');
      }
      await cs.addSource(handle, { label: opts.micLabel });
      for (const hook of sessionHooks.list()) {
        const cleanup = hook.onStart?.(cs);
        if (cleanup) cs.cleanups.push(cleanup);
      }
    } catch (e) {
      await cs.stop({ keepError: true, error: e });
      throw e;
    }
    return cs;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Registers a callback fired when the session stops (after sources are closed). */
  onStop(cb: () => void): void {
    this.stopCbs.push(cb);
  }

  /** Registers a segment gate (see `SegmentGate`); returns the unregister function. */
  addSegmentGate(gate: SegmentGate): () => void {
    this.gates.add(gate);
    return () => void this.gates.delete(gate);
  }

  /** Removes already shown segments from the transcript (late cross-talk retraction). */
  retractSegments(ids: string[]): void {
    for (const id of ids) this.retracted.add(id);
    transcriptStore.getState().remove(ids);
  }

  getHandle(sourceId: string): AudioSourceHandle | undefined {
    return this.sources.get(sourceId)?.handle;
  }
  listSources(): Source[] {
    return [...this.sources.values()].map((s) => s.source);
  }

  /** Adds an audio source and starts a dedicated engine session for it. */
  async addSource(handle: AudioSourceHandle, o: AddSourceOptions = {}): Promise<Source> {
    const env = getRuntimeEnv();
    const config = this.engineConfig();
    const cap = this.engine.capabilities(env, config);
    if (this.sources.size >= cap.maxConcurrentSessions) {
      await handle.stop();
      throw new CaptureError('tooManySources', 'too many concurrent sources');
    }
    const source: Source = {
      id: handle.id,
      sessionId: this.session.id,
      kind: handle.kind as SourceKind,
      participantId: o.participantId,
      label: o.label ?? handle.label,
    };
    const rt: SourceRuntime = {
      source,
      handle,
      chain: Promise.resolve(),
      seen: new Set(),
      originMs: Date.now() - (handle.ring?.writeCursor() ?? 0) / 16,
      engineOriginMs: Date.now(),
      unsubLevel: handle.onLevel((l) => this.trackSpeechOnset(rt, l.rms)),
    };
    this.sources.set(source.id, rt);
    transcriptStore.getState().addSource(source);
    this.setSourceState(source, 'connecting');
    handle.onEnded(() => {
      if (!this.stopped) this.setSourceState(source, 'closed');
    });
    await this.openEngine(rt);
    return source;
  }

  async removeSource(sourceId: string): Promise<void> {
    const rt = this.sources.get(sourceId);
    if (!rt) return;
    this.sources.delete(sourceId);
    rt.unsubLevel();
    await rt.engineSession?.close().catch(() => undefined);
    await rt.pump?.catch(() => undefined);
    await rt.handle.stop();
    this.setSourceState(rt.source, 'closed');
  }

  /** Pause: closes engine sessions (cloned tracks/recognizers keep listening otherwise) and mutes the sources. */
  async pause(): Promise<void> {
    if (this.paused || this.stopped) return;
    this.paused = true;
    sessionStatusStore.setState({ phase: 'paused' });
    for (const rt of this.sources.values()) {
      rt.handle.pause();
      await rt.engineSession?.close().catch(() => undefined);
      await rt.pump?.catch(() => undefined);
      rt.engineSession = undefined;
      this.meter.stop(rt.source.id);
    }
  }

  async resume(): Promise<void> {
    if (!this.paused || this.stopped) return;
    this.paused = false;
    sessionStatusStore.setState({ phase: 'live' });
    for (const rt of this.sources.values()) {
      rt.handle.resume();
      this.setSourceState(rt.source, 'connecting');
      await this.openEngine(rt);
    }
  }

  async stop(o: { keepError?: boolean; error?: unknown } = {}): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    sessionStatusStore.setState({ phase: 'stopping' });
    this.abort.abort();
    for (const c of this.cleanups.splice(0)) await Promise.resolve(c()).catch(() => undefined);
    for (const id of [...this.sources.keys()]) await this.removeSource(id);
    this.finishBilling();
    this.attributor.dispose?.();
    for (const cb of this.stopCbs.splice(0)) cb();
    const keep = settingsStore.getState().historyEnabled;
    await this.recorder.finish({ keep }).catch(() => undefined);
    this.recorder.stop();
    if (active === this) active = undefined;
    if (o.keepError && o.error) {
      const e = o.error as { code?: string; scope?: 'audio' | 'engine'; message?: string };
      sessionStatusStore.setState({
        phase: 'error',
        sources: {},
        error: { code: e.code ?? 'unknown', message: e.message ?? String(o.error), fatal: true, scope: e.scope ?? 'engine' },
      }, true);
    } else {
      resetSessionStatus();
    }
  }

  // ───────────────────────── internals ─────────────────────────

  private engineConfig(): Record<string, unknown> {
    return settingsStore.getState().engineConfigs[this.engine.id] ?? {};
  }

  private async openEngine(rt: SourceRuntime): Promise<void> {
    const { userTerms } = settingsStore.getState();
    const vocabulary = buildVocabulary({ participants: this.opts.participants, userTerms });
    let credentials;
    try {
      credentials = (await getCredential(this.engine.id)) ?? { kind: 'none' as const };
    } catch (e) {
      if (!(e instanceof VaultError) || e.code !== 'no-key') throw e;
      // locked vault, unlock cancelled: fail the start with a localized message instead of an unhandled rejection
      const message = i18next.t('vault:errors.locked');
      this.fail(rt, { code: 'vault-locked', message, fatal: true });
      throw new CaptureError('vault-locked', message);
    }
    rt.rate = effectiveRate(this.engine.id, this.engineConfig()).perMinuteUsd;
    // engines report times relative to the source's first sample ('source', cloud engines) or to the moment their
    // session opened ('open': on-device engines); either way they must land on the session clock
    rt.engineOriginMs = this.engine.capabilities(getRuntimeEnv(), this.engineConfig()).timeBase === 'open' ? Date.now() : rt.originMs;
    try {
      rt.engineSession = await this.engine.open({
        source: engineInput?.(rt.handle) ?? rt.handle,
        language: this.session.language,
        vocabulary,
        credentials,
        signal: this.abort.signal,
        config: this.engineConfig(),
        releaseSource:
          rt.source.kind === 'mic'
            ? async () => {
                rt.unsubLevel();
                await rt.handle.stop();
              }
            : undefined,
      });
    } catch (e) {
      this.fail(rt, { code: (e as { code?: string }).code ?? 'unknown', message: (e as Error).message, fatal: true });
      throw new CaptureError((e as { code?: string }).code ?? 'unknown', (e as Error).message);
    }
    const sess = rt.engineSession;
    rt.pump = (async () => {
      for await (const ev of sess.events) this.onEvent(rt, ev);
    })().catch((e) => this.fail(rt, { code: 'unknown', message: String(e), fatal: true }));
  }

  private onEvent(rt: SourceRuntime, ev: SttEvent): void {
    switch (ev.type) {
      case 'status':
        this.setSourceState(rt.source, ev.state === 'closed' ? 'closed' : ev.state);
        break;
      case 'error':
        this.fail(rt, { code: ev.code ?? 'unknown', message: ev.message, fatal: ev.fatal });
        break;
      case 'interim':
      case 'final':
        this.onText(rt, ev);
        break;
    }
  }

  private fail(rt: SourceRuntime, e: { code: string; message: string; fatal: boolean }): void {
    if (this.stopped) return;
    sessionStatusStore.setState((s) => ({
      error: { ...e, scope: 'engine' },
      phase: e.fatal ? 'error' : s.phase,
      sources: e.fatal ? { ...s.sources, [rt.source.id]: { ...s.sources[rt.source.id]!, state: 'error' } } : s.sources,
    }));
  }

  /** Stamps the metered usage of a paid engine on the session and adds it to the monthly ledger. */
  private finishBilling(): void {
    this.meter.stopAll();
    if (!isPaidEngine(this.engine.id)) return;
    const u = this.meter.snapshot();
    if (u.seconds <= 0) return;
    const billing = { seconds: Math.round(u.seconds), ...(u.unpricedSeconds === 0 ? { costUsd: u.costUsd } : {}) };
    transcriptStore.setState((s) => (s.session?.id === this.session.id ? { session: { ...s.session, billing }, rev: s.rev + 1 } : s));
    addToLedger(this.engine.id, this.session.startedAt, u);
  }

  private setSourceState(source: Source, state: SourceState): void {
    // provider time is billed only while the connection is live (not while connecting, reconnecting, paused or closed)
    if (state === 'live') this.meter.start(source.id, this.sources.get(source.id)?.rate);
    else this.meter.stop(source.id);
    sessionStatusStore.setState((s) => {
      const sources = { ...s.sources, [source.id]: { id: source.id, label: source.label, kind: source.kind, state } };
      const anyLive = Object.values(sources).some((x) => x.state === 'live');
      const phase = s.phase === 'starting' || s.phase === 'live' ? (anyLive ? 'live' : s.phase) : s.phase;
      return { sources, phase, error: state === 'live' ? undefined : s.error };
    });
  }

  private trackSpeechOnset(rt: SourceRuntime, rms: number): void {
    const now = performance.now();
    if (rms >= SPEECH_RMS) {
      if (rt.onsetAt === undefined && (rt.quietSince === undefined || now - rt.quietSince >= QUIET_MS)) rt.onsetAt = now;
      rt.quietSince = undefined;
    } else rt.quietSince ??= now;
  }

  private onText(rt: SourceRuntime, ev: Extract<SttEvent, { type: 'interim' | 'final' }>): void {
    const id = `${rt.source.id}:${ev.segKey}`;
    const first = !rt.seen.has(id);
    if (first && rt.onsetAt !== undefined) {
      const lat = Math.min(10_000, performance.now() - rt.onsetAt);
      this.latencyEma = this.latencyEma === undefined ? lat : this.latencyEma * 0.7 + lat * 0.3;
      sessionStatusStore.setState({ latencyMs: Math.round(this.latencyEma) });
      rt.onsetAt = undefined;
    }
    rt.seen.add(id);
    const now = Date.now() - this.session.startedAt;
    const skew = rt.engineOriginMs - this.session.startedAt;
    const base = {
      id,
      sourceId: rt.source.id,
      text: ev.text,
      t0: ev.t0 === undefined ? now : Math.max(0, ev.t0 + skew),
      t1: ev.t1 === undefined ? now : Math.max(0, ev.t1 + skew),
      final: ev.type === 'final',
      providerSpeaker: ev.providerSpeaker,
    };
    rt.chain = rt.chain.then(async () => {
      for (const gate of this.gates) {
        // a failing gate must never swallow captions
        const keep = await Promise.resolve(
          gate({ sourceId: rt.source.id, segId: id, text: ev.text, final: ev.type === 'final', t0: base.t0, t1: base.t1 }),
        ).catch(() => true);
        if (!keep) return;
      }
      this.retracted.delete(id);
      const res = await this.attributor.attribute({
        segment: base,
        source: rt.source,
        providerLabel: ev.providerSpeaker,
        participants: Object.values(transcriptStore.getState().participants),
      });
      const patch = {
        text: ev.text,
        t1: base.t1,
        providerSpeaker: ev.providerSpeaker,
        speakerId: res.speakerId,
        attribution: res.kind,
        candidates: res.attribution.candidates,
        p1: res.attribution.p1,
        margin: res.attribution.margin,
        ...(ev.type === 'final' ? { words: ev.words, confidence: ev.confidence } : {}),
      };
      if (this.retracted.has(id)) return;
      if (!transcriptStore.getState().segments[id]) {
        const seg: Segment = {
          id,
          sessionId: this.session.id,
          sourceId: rt.source.id,
          speakerId: res.speakerId,
          providerSpeaker: ev.providerSpeaker,
          attribution: res.kind,
          candidates: res.attribution.candidates,
          p1: res.attribution.p1,
          margin: res.attribution.margin,
          text: ev.text,
          words: ev.type === 'final' ? ev.words : undefined,
          t0: base.t0,
          t1: base.t1,
          final: false,
          edited: false,
          confidence: ev.type === 'final' ? ev.confidence : undefined,
        };
        transcriptStore.getState().append(seg);
      } else if (ev.type === 'interim') {
        transcriptStore.getState().update(id, patch);
      }
      if (ev.type === 'final') transcriptStore.getState().finalize(id, patch);
    });
  }
}

/**
 * Web runtime of the speaker-separation stack (DESIGN §5): one instance per capture session. It owns the per-source
 * analysis pipelines (VAD → regions → embedding windows), the fusion engine, the re-training monitor and the glue to
 * the transcript/roster stores. The fusion *attributor* (`attributor.ts`) and the UI (`api.ts`) only see this class.
 */
import { newId, type Attribution, type Participant, type Segment } from '@dc/core';
import type { AudioSourceHandle } from '@dc/audio';
import {
  createFusionEngine,
  createRetrainMonitor,
  createSourceAttributor,
  createWorkerSpeakerPipeline,
  DEFAULT_THRESHOLDS,
  warmUpAnalysisModels,
  type AttributionInput,
  type CertaintyState,
  type Suggestion,
  type AttributionResult,
  type Attributor,
  type AttributorContext,
  type CertaintyThresholds,
  type EnrolledSpeaker,
  type FusionEngineApi,
  type RetrainMonitorApi,
  type SegmentDebug,
  type SpeechRegion,
  type SpeakerPipeline,
  type VoiceFrame,
} from '@dc/analysis';
import { getDb, getVoiceProfile, settingsStore, transcriptStore } from '@dc/store';
import type { CaptionSession } from '../../session/captionSession';
import { i18next } from '../../i18n';
import { nextPaletteColor } from '../../components/participants/rules';
import { primaryParticipantId, rosterStore } from '../../state/roster';
import {
  ATTRIBUTION_SETTINGS,
  idleQuickRound,
  setSpeakerRuntime,
  speakerStore,
  type DebugExport,
  type ReassignScope,
  type SpeakerRuntime,
  type TimelinePoint,
} from './api';
import { followingRun } from './corrections';
import { QuickRoundController } from './quickRound';

const SETTLE_TIMEOUT_MS = 1500;
const TIMELINE_MAX = 300;
const UI_REFRESH_MS = 500;
const SOURCE_POLL_MS = 500;
/** persisted ids of auto-created "Speaker N" participants (removed at the next session start unless renamed / history on) */
const AUTO_PARTICIPANTS_KEY = 'attribution.autoParticipants';

type PipelineRt = {
  sourceId: string;
  pipeline: SpeakerPipeline;
  /** session ms − audio ms (constant offset between the two clocks of this source) */
  offsetMs: number;
  openRegion?: SpeechRegion;
  lastWindowEnd: number;
  waiters: Set<() => void>;
  off: () => void;
  levels: LevelAggregator;
};

/** Per-second speech level / noise floor from VAD frames (feeds the re-training cause check). */
class LevelAggregator {
  private speech: number[] = [];
  private quiet: number[] = [];
  private bucketStart = -1;

  push(f: VoiceFrame, emit: (l: { speechDb?: number; noiseDb?: number }) => void): void {
    const sec = Math.floor(f.t / 1000);
    if (this.bucketStart < 0) this.bucketStart = sec;
    if (sec !== this.bucketStart) {
      const out: { speechDb?: number; noiseDb?: number } = {};
      if (this.speech.length >= 5) out.speechDb = dbOf(this.speech.reduce((a, b) => a + b, 0) / this.speech.length);
      if (this.quiet.length >= 5) {
        const sorted = [...this.quiet].sort((a, b) => a - b);
        out.noiseDb = dbOf(sorted[Math.floor(sorted.length * 0.1)]!);
      }
      if (out.speechDb !== undefined || out.noiseDb !== undefined) emit(out);
      this.speech = [];
      this.quiet = [];
      this.bucketStart = sec;
    }
    (f.speech ? this.speech : this.quiet).push(f.rms);
  }
}

const dbOf = (rms: number): number => (rms > 1e-5 ? 20 * Math.log10(rms) : -100);

type ModelsPromise = Promise<{ embedder: 'fp32' | 'int8'; provider: string }>;
let modelsPromise: ModelsPromise | undefined;

/** Loads (once per page) VAD + embedder into the workers; progress/status goes to `speakerStore.models`. */
export function ensureAnalysisModels(): ModelsPromise {
  if (modelsPromise) return modelsPromise;
  const embedder = settingsStore.getState().getExtra<'auto' | 'fp32' | 'int8'>(ATTRIBUTION_SETTINGS.embedder, 'auto');
  speakerStore.setState((s) => ({ models: { ...s.models, status: 'loading', progress: 0, error: undefined } }));
  modelsPromise = warmUpAnalysisModels({
    embedder,
    onProgress: ({ loaded, total }) =>
      speakerStore.setState((s) => ({ models: { ...s.models, progress: total > 0 ? Math.min(1, loaded / total) : 0 } })),
  }).then(
    (r) => {
      speakerStore.setState((s) => ({ models: { status: 'ready', progress: 1, embedder: r.embedder, provider: r.provider, error: s.models.error && undefined } }));
      return r;
    },
    (e: unknown) => {
      modelsPromise = undefined; // allow a retry with the next session
      speakerStore.setState((s) => ({ models: { ...s.models, status: 'error', error: e instanceof Error ? e.message : String(e) } }));
      throw e;
    },
  );
  // an unhandled rejection must not escape when nobody awaits (the status store carries the error)
  modelsPromise.catch(() => undefined);
  return modelsPromise;
}

export class SessionSpeakerRuntime implements SpeakerRuntime {
  readonly sessionId: string;
  readonly fusion: FusionEngineApi;
  readonly monitor: RetrainMonitorApi;
  private readonly fallback: Attributor;
  private session: CaptionSession | undefined;
  private readonly pipelines = new Map<string, PipelineRt>();
  private readonly cleanups: (() => void)[] = [];
  private readonly created = new Map<string, string>();
  private readonly timeline: TimelinePoint[] = [];
  private readonly retrainEvents: unknown[] = [];
  private readonly quick: QuickRoundController;
  private profilesReady: Promise<void> = Promise.resolve();
  private modelsReady = false;
  private disposed = false;
  private uiDirty = true;
  private uiTimer: ReturnType<typeof setInterval> | undefined;
  private selfApplying = false;
  private suggestionId: string | undefined;

  constructor(private readonly ctx: AttributorContext) {
    this.sessionId = ctx.sessionId;
    this.fallback = createSourceAttributor(ctx);
    const settings = settingsStore.getState();
    const thresholds = settings.getExtra<CertaintyThresholds>(ATTRIBUTION_SETTINGS.thresholds, DEFAULT_THRESHOLDS);
    this.fusion = createFusionEngine({ thresholds: { ...DEFAULT_THRESHOLDS, ...thresholds }, adoptFirstClusterAs: this.adoptTarget(ctx.participants) });
    this.monitor = createRetrainMonitor();
    this.quick = new QuickRoundController(this.fusion, {
      onState: (quickRound) => speakerStore.setState({ quickRound }),
      onFinished: (ids) => this.finishQuickRound(ids),
    });
    setSpeakerRuntime(this);
    speakerStore.setState({
      sessionId: ctx.sessionId,
      speakers: [],
      timeline: [],
      suggestion: undefined,
      quickRound: idleQuickRound,
      metrics: this.monitor.metrics(Date.now()),
    });
    this.wire();
  }

  // ───────────────────────── lifecycle ─────────────────────────

  private adoptTarget(participants: readonly Participant[]): string | undefined {
    const id = primaryParticipantId(participants);
    const p = participants.find((x) => x.id === id);
    return p && !p.profileId ? p.id : undefined;
  }

  private wire(): void {
    this.cleanups.push(
      this.fusion.on('speakerCreated', ({ id, ordinal }) => this.onSpeakerCreated(id, ordinal)),
      this.fusion.on('speakersMerged', ({ from, into }) => this.onSpeakersMerged(from, into)),
      this.fusion.on('changed', () => {
        this.uiDirty = true;
      }),
      settingsStore.subscribe((s, prev) => {
        if (s.extras === prev.extras) return;
        const t = s.getExtra<CertaintyThresholds>(ATTRIBUTION_SETTINGS.thresholds, DEFAULT_THRESHOLDS);
        this.fusion.setThresholds({ ...DEFAULT_THRESHOLDS, ...t });
      }),
      // corrections made anywhere (roster merge, the legacy single-segment dialog) teach the engine
      transcriptStore.getState().subscribeOps((op, origin) => {
        if (this.selfApplying || origin !== 'local' || op.op !== 'reattribute' || op.attribution !== 'manual' || !op.speakerId) return;
        this.learn(op.ids, op.speakerId);
      }),
      rosterStore.subscribe((s, prev) => {
        if (s.participants === prev.participants) return;
        const alive = new Set(s.participants.map((p) => p.id));
        for (const p of prev.participants) if (!alive.has(p.id)) this.fusion.removeSpeaker(p.id);
      }),
    );
    this.uiTimer = setInterval(() => this.refreshUi(), UI_REFRESH_MS);
  }

  /** Called by the session hook once the main mic source exists. */
  attach(session: CaptionSession): void {
    this.session = session;
    void this.removeStaleAutoParticipants();
    this.profilesReady = this.loadProfiles().catch((e: unknown) => console.error('[speakers] loading voice profiles failed', e));
    void ensureAnalysisModels().then(
      () => {
        this.modelsReady = true;
        this.syncSources();
      },
      (e: unknown) => console.error('[speakers] speaker models unavailable, falling back to source attribution', e),
    );
    const poll = setInterval(() => this.syncSources(), SOURCE_POLL_MS);
    this.cleanups.push(() => clearInterval(poll));
    this.syncSources();
  }

  private async loadProfiles(): Promise<void> {
    const list: EnrolledSpeaker[] = [];
    for (const p of transcriptStore.getState().participants ? Object.values(transcriptStore.getState().participants) : []) {
      if (!p.profileId) continue;
      const profile = await getVoiceProfile(p.profileId);
      if (profile) list.push({ speakerId: p.id, name: p.name, centroid: profile.centroid, samples: profile.samples });
    }
    if (list.length > 0 && !this.disposed) this.fusion.setEnrolled(list);
  }

  private isExact(source: { participantId?: string }): boolean {
    const id = source.participantId;
    return !!id && !!transcriptStore.getState().participants[id];
  }

  private syncSources(): void {
    if (!this.session || !this.modelsReady || this.disposed) return;
    for (const source of this.session.listSources()) {
      if (this.pipelines.has(source.id) || this.isExact(source)) continue;
      const handle = this.session.getHandle(source.id);
      if (!handle) continue;
      try {
        this.startPipeline(source.id, handle);
      } catch (e) {
        console.error('[speakers] could not start the analysis pipeline for', source.id, e);
      }
    }
  }

  private startPipeline(sourceId: string, handle: AudioSourceHandle): void {
    const startedAt = this.session!.session.startedAt;
    const audioNowMs = handle.ring.writeCursor() / 16;
    const offsetMs = Date.now() - startedAt - audioNowMs;
    const pipeline = createWorkerSpeakerPipeline(handle, { sourceId });
    const rt: PipelineRt = {
      sourceId,
      pipeline,
      offsetMs,
      lastWindowEnd: 0,
      waiters: new Set(),
      off: () => undefined,
      levels: new LevelAggregator(),
    };
    rt.off = pipeline.subscribe((e) => {
      switch (e.type) {
        case 'frame':
          rt.levels.push(e.frame, (l) => this.monitor.recordLevel({ at: Date.now(), ...l }));
          this.quick.onFrame(e.frame);
          break;
        case 'region':
          rt.openRegion = e.region.open ? e.region : undefined;
          this.fusion.ingestRegion(e.region);
          break;
        case 'window':
          rt.lastWindowEnd = Math.max(rt.lastWindowEnd, e.window.t1);
          this.fusion.ingestWindow(e.window);
          this.uiDirty = true;
          break;
      }
      for (const w of [...rt.waiters]) w();
    });
    this.pipelines.set(sourceId, rt);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.uiTimer);
    this.quick.cancel();
    for (const c of this.cleanups.splice(0)) c();
    for (const rt of this.pipelines.values()) {
      rt.off();
      rt.pipeline.close();
    }
    this.pipelines.clear();
    this.fusion.dispose();
    setSpeakerRuntime(undefined);
    speakerStore.setState({ sessionId: undefined, suggestion: undefined, quickRound: idleQuickRound });
  }

  // ───────────────────────── attribution ─────────────────────────

  /** Waits (bounded) until the windows covering audio up to `t1` exist, including the tail window of a closing region. */
  private async quiesce(rt: PipelineRt, t1: number): Promise<void> {
    const deadline = performance.now() + SETTLE_TIMEOUT_MS;
    const covered = () => rt.lastWindowEnd >= t1 - 750 || (rt.openRegion === undefined && !!rt.waiters);
    await rt.pipeline.settle(t1, SETTLE_TIMEOUT_MS);
    while (rt.openRegion && !covered() && performance.now() < deadline) {
      await new Promise<void>((resolve) => {
        const done = () => {
          rt.waiters.delete(done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 120);
        rt.waiters.add(done);
      });
    }
    await rt.pipeline.settle(t1 + 2000, Math.max(100, deadline - performance.now()));
  }

  async attribute(input: AttributionInput): Promise<AttributionResult> {
    if (this.isExact(input.source)) return this.fallback.attribute(input) as AttributionResult;
    await this.profilesReady;
    const rt = this.pipelines.get(input.source.id);
    if (!rt) return this.fallback.attribute(input) as AttributionResult;
    const { segment } = input;
    const t0 = Math.max(0, segment.t0 - rt.offsetMs);
    const t1 = Math.max(t0, segment.t1 - rt.offsetMs);
    if (segment.final) await this.quiesce(rt, t1);
    if (this.disposed) return this.fallback.attribute(input) as AttributionResult;
    const d = this.fusion.attribute({
      segmentId: segment.id,
      sourceId: input.source.id,
      t0,
      t1,
      final: segment.final,
      ...(input.providerLabel !== undefined ? { providerLabel: input.providerLabel } : {}),
    });
    let { speakerId, attribution, kind } = d;
    // Before any voice is known (no enrollment, no cluster yet) behave like the single-mic default: the primary
    // participant owns the mic until the first cluster adopts it.
    const adopt = this.fusion.config.adoptFirstClusterAs;
    if (speakerId === undefined && adopt && this.fusion.speakerIds().length === 0) {
      speakerId = adopt;
      kind = 'cluster';
      attribution = adoptedAttribution(adopt, d.attribution);
    }
    this.pushTimeline({ segmentId: segment.id, at: Date.now(), p1: attribution.p1, margin: attribution.margin, state: d.state, final: segment.final });
    if (segment.final) this.recordFinal(segment.id, d.state, attribution);
    return { kind, speakerId, attribution };
  }

  private recordFinal(id: string, state: CertaintyState, a: Attribution): void {
    const runnerUp = a.candidates.find((c, i) => i > 0 && c.speakerId !== 'new')?.speakerId;
    this.monitor.recordSegment({ id, state, top: a.top, margin: a.margin, at: Date.now(), ...(runnerUp ? { runnerUp } : {}) });
    for (const s of this.fusion.speakers()) if (s.kind === 'cluster') this.monitor.recordClusterSpeech(s.id, s.speechMs);
    this.uiDirty = true;
    this.evaluateRetrain();
  }

  private pushTimeline(p: TimelinePoint): void {
    const i = this.timeline.findIndex((x) => x.segmentId === p.segmentId);
    if (i >= 0) this.timeline[i] = p;
    else {
      this.timeline.push(p);
      if (this.timeline.length > TIMELINE_MAX) this.timeline.shift();
    }
    this.uiDirty = true;
  }

  // ───────────────────────── corrections ─────────────────────────

  /** Feeds a manual reassignment into the engine and the re-training monitor. */
  learn(segmentIds: string[], speakerId: string): void {
    this.fusion.correct(segmentIds, speakerId);
    this.monitor.recordCorrection(Date.now());
    this.uiDirty = true;
    this.evaluateRetrain();
  }

  reassign(segmentId: string, speakerId: string, scope: ReassignScope): string[] {
    const s = transcriptStore.getState();
    const ids = scope === 'this' ? (s.segments[segmentId] ? [segmentId] : []) : followingRun(s.timeline, s.segments, segmentId);
    if (ids.length === 0) return [];
    this.selfApplying = true;
    try {
      s.reattribute(ids, speakerId, 'manual', {
        candidates: [{ speakerId, p: 1, evidence: { windows: 0 } }],
        p1: 1,
        margin: 1,
      });
    } finally {
      this.selfApplying = false;
    }
    this.learn(ids, speakerId);
    return ids;
  }

  async merge(fromId: string, intoId: string): Promise<void> {
    this.fusion.mergeSpeakers(fromId, intoId);
    await rosterStore.getState().merge(fromId, intoId);
    this.uiDirty = true;
  }

  async split(fromId: string, segmentIds: string[]): Promise<string | undefined> {
    const id = this.fusion.splitOff(fromId, segmentIds, newId('p_'));
    if (!id) return undefined;
    const ordinal = this.fusion.speakers().find((x) => x.id === id)?.ordinal ?? this.created.size + 1;
    this.createParticipant(id, ordinal);
    this.selfApplying = true;
    try {
      transcriptStore.getState().reattribute(segmentIds, id, 'manual', {
        candidates: [{ speakerId: id, p: 1, evidence: { windows: 0 } }],
        p1: 1,
        margin: 1,
      });
    } finally {
      this.selfApplying = false;
    }
    this.monitor.recordCorrection(Date.now());
    this.uiDirty = true;
    return id;
  }

  // ───────────────────────── speakers created / merged ─────────────────────────

  private clusterName(ordinal: number): string {
    return i18next.t('speakers:clusterName', { n: ordinal });
  }

  private createParticipant(id: string, ordinal: number): void {
    const existing = transcriptStore.getState().participants;
    if (existing[id]) return;
    const list = Object.values(existing);
    const p: Participant = {
      id,
      name: this.clusterName(ordinal),
      color: nextPaletteColor(list),
      side: 'left',
      isMe: false,
      aliases: [],
    };
    this.created.set(id, p.name);
    // visible immediately (the segment that created it is appended right after this call) …
    transcriptStore.getState().setParticipants([...list, p]);
    // … and persisted as a "regular" until the next session start cleans up unnamed ones
    void rosterStore.getState().upsert(p);
    const auto = settingsStore.getState().getExtra<Record<string, string>>(AUTO_PARTICIPANTS_KEY, {});
    settingsStore.getState().setExtra(AUTO_PARTICIPANTS_KEY, { ...auto, [id]: p.name });
  }

  private onSpeakerCreated(id: string, ordinal: number): void {
    this.createParticipant(id, ordinal);
  }

  private onSpeakersMerged(from: string, into: string): void {
    const s = transcriptStore.getState();
    const ids = Object.values(s.segments)
      .filter((x) => x.speakerId === from)
      .map((x) => x.id);
    if (ids.length > 0) {
      this.selfApplying = true;
      try {
        s.reattribute(ids, into, 'cluster');
      } finally {
        this.selfApplying = false;
      }
    }
    void rosterStore.getState().remove(from);
  }

  private async removeStaleAutoParticipants(): Promise<void> {
    const settings = settingsStore.getState();
    const auto = settings.getExtra<Record<string, string>>(AUTO_PARTICIPANTS_KEY, {});
    if (Object.keys(auto).length === 0) return;
    if (settings.historyEnabled) {
      settings.setExtra(AUTO_PARTICIPANTS_KEY, undefined);
      return;
    }
    const keep: Record<string, string> = {};
    for (const [id, name] of Object.entries(auto)) {
      const p = rosterStore.getState().participants.find((x) => x.id === id);
      if (!p) continue;
      if (p.name === name && !p.profileId && !transcriptStore.getState().participants[id]) await rosterStore.getState().remove(id);
      else if (transcriptStore.getState().participants[id] && p.name === name) keep[id] = name;
    }
    settings.setExtra(AUTO_PARTICIPANTS_KEY, Object.keys(keep).length ? keep : undefined);
  }

  // ───────────────────────── re-training suggestion & quick round ─────────────────────────

  private evaluateRetrain(): void {
    if (this.disposed || this.quick.isActive()) return;
    const sug = this.monitor.evaluate(Date.now());
    if (sug && sug.id !== this.suggestionId) {
      this.suggestionId = sug.id;
      speakerStore.setState({ suggestion: sug });
    }
  }

  answerSuggestion(action: 'now' | 'later' | 'dismissed' | 'notThisSession'): void {
    const sug = speakerStore.getState().suggestion;
    if (!sug) return;
    const now = Date.now();
    if (action === 'notThisSession') {
      this.monitor.muteSession();
      this.monitor.answer(sug.id, 'dismissed', now);
    } else this.monitor.answer(sug.id, action, now);
    this.persistRetrainEvent(sug, action === 'notThisSession' ? 'dismissed' : action);
    speakerStore.setState({ suggestion: undefined });
    if (action === 'now') this.startQuickRound(sug.speakerIds);
  }

  startQuickRound(speakerIds: string[]): void {
    const known = speakerIds.filter((id) => !!transcriptStore.getState().participants[id]);
    if (known.length === 0) return;
    speakerStore.setState({ suggestion: undefined });
    this.quick.start(known);
  }

  cancelQuickRound(): void {
    this.quick.cancel();
  }

  private finishQuickRound(ids: string[]): void {
    this.monitor.roundFinished(Date.now(), ids);
    this.uiDirty = true;
  }

  private persistRetrainEvent(sug: Suggestion, action: 'now' | 'later' | 'dismissed'): void {
    const event = {
      id: newId('rt_'),
      sessionId: this.sessionId,
      at: Date.now(),
      trigger: sug.trigger,
      speakerIds: sug.speakerIds,
      action,
      lowRateBefore: sug.lowRate,
    };
    this.retrainEvents.push(event);
    // ephemeral by default (§8): the session row only exists when history is on
    if (!settingsStore.getState().historyEnabled) return;
    void getDb()
      .retrainEvents.put(event)
      .catch((e: unknown) => console.error('[speakers] saving the retrain event failed', e));
  }

  // ───────────────────────── debug / ui state ─────────────────────────

  segmentDebug(segmentId: string): SegmentDebug | undefined {
    return this.fusion.segmentDebug(segmentId);
  }

  exportDebug(includeText = false): DebugExport {
    const s = transcriptStore.getState();
    const snap = this.fusion.debugSnapshot();
    const { speakers, ...fusionRest } = snap;
    const segments = this.fusion.allSegmentDebug().map((d) => {
      const seg: Segment | undefined = s.segments[d.segmentId];
      return {
        ...d,
        ...(includeText && seg ? { text: seg.text } : {}),
        ...(seg?.speakerId ? { speakerId: seg.speakerId } : {}),
        attribution: seg?.attribution ?? d.kind,
      };
    });
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      sessionId: this.sessionId,
      language: s.session?.language ?? '',
      engineId: s.session?.engineId ?? '',
      thresholds: { ...DEFAULT_THRESHOLDS, ...settingsStore.getState().getExtra(ATTRIBUTION_SETTINGS.thresholds, DEFAULT_THRESHOLDS) },
      speakers: speakers.map(({ centroid: _centroid, ...rest }) => rest),
      fusion: fusionRest,
      metrics: this.monitor.metrics(Date.now()),
      retrainEvents: this.retrainEvents,
      segments,
    };
  }

  private refreshUi(): void {
    if (this.disposed || !this.uiDirty) return;
    this.uiDirty = false;
    speakerStore.setState((s) => ({
      speakers: this.fusion.speakers(),
      metrics: this.monitor.metrics(Date.now()),
      timeline: [...this.timeline],
      rev: s.rev + 1,
    }));
  }
}

/** The adopted-participant presentation of a 'new'-only decision: one exact-looking candidate. */
function adoptedAttribution(speakerId: string, from: Attribution): Attribution {
  const windows = from.candidates[0]?.evidence.windows ?? 0;
  return { candidates: [{ speakerId, p: 1, evidence: { windows } }], top: speakerId, p1: 1, margin: 1 };
}

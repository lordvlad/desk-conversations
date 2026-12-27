/**
 * P3 contracts (DESIGN §5): the types that the audio pipeline (slice A), the fusion engine (B1), the re-training
 * logic (B2), the UI (U1/U2) and the web runtime glue agree on. Pure types — no runtime code.
 *
 * Time bases
 *  - "audio ms": milliseconds since the *audio source started* (= `startSample / 16` of `AudioSourceHandle.subscribe`).
 *    Everything produced by the audio pipeline (frames, regions, windows) and every `FusionQuery` uses audio ms.
 *  - "session ms": ms since session start (`Segment.t0/t1`). The web runtime converts between the two per source.
 *  - "clock ms": `Date.now()`-style wall clock (injectable `now()` in tests); used for cooldowns / rolling windows.
 */
import type { Attribution, AttributionKind, Candidate } from '@dc/core';
import type { CertaintyState, CertaintyThresholds } from '../types';

// ───────────────────────────── A: audio-side analysis ─────────────────────────────

/** One 32 ms (512-sample @ 16 kHz, the frame size Silero v5 requires) voice-activity reading. `t` = frame start, audio ms. */
export type VoiceFrame = { t: number; speech: boolean; p: number; rms: number };

/** Shared contract with P5 (do not change shape). */
export type VoiceActivity = {
  subscribe(cb: (f: VoiceFrame) => void): () => void;
  close(): void;
};

/** A contiguous speech region of one source (hysteresis + min speech / min silence applied). `t1` grows while `open`. */
export type SpeechRegion = { id: number; sourceId: string; t0: number; t1: number; open: boolean };

/** One speaker-embedding window (nominal 1.5 s, hop 0.75 s, inside a speech region; tail/short regions give `short`). */
export type EmbeddingWindow = {
  /** unique per session+source, e.g. `${sourceId}:${n}` */
  id: string;
  sourceId: string;
  regionId: number;
  /** audio ms */
  t0: number;
  t1: number;
  /** L2-normalised speaker embedding (256-d for WeSpeaker ResNet34) */
  emb: Float32Array;
  /** mean linear rms of the window's samples (0..1) */
  rms: number;
  /** fraction of the window's 32 ms frames that VAD marked as speech */
  speechRatio: number;
  /** true when shorter than the nominal 1.5 s (tail window or short region) */
  short: boolean;
};

export type PipelineEvent =
  | { type: 'frame'; frame: VoiceFrame }
  | { type: 'region'; region: SpeechRegion }
  | { type: 'window'; window: EmbeddingWindow };

/** Per-source local analysis: VAD → speech regions → embedding windows. Transport-agnostic (workers or in-process). */
export interface SpeakerPipeline {
  readonly sourceId: string;
  /** feed 16 kHz mono frames in order (any length); `startSample` = absolute index of `frame[0]` */
  push(frame: Float32Array, startSample: number): void;
  subscribe(cb: (e: PipelineEvent) => void): () => void;
  /** closes the open region and embeds pending tail audio; resolves when every window event was delivered */
  flush(): Promise<void>;
  /** resolves once all windows that *start* before `audioMs` and are already scheduled were delivered (or after `timeoutMs`) */
  settle(audioMs: number, timeoutMs: number): Promise<void>;
  close(): void;
}

// ───────────────────────────── B1: fusion engine ─────────────────────────────

/** Platt-style calibration of a cosine into a log-odds: `logit(same | cos) = a·cos + b` (balanced prior). */
export type Platt = { a: number; b: number };

export type SpeakerKind = 'enrolled' | 'cluster';

/** An enrolled voice handed to the fusion engine (from a decrypted `VoiceProfile`). `speakerId` = participant id. */
export type EnrolledSpeaker = {
  speakerId: string;
  name: string;
  centroid: Float32Array;
  samples: Float32Array[];
};

export type SpeakerInfo = {
  id: string;
  kind: SpeakerKind;
  /** only for clusters: 1-based creation ordinal ("Speaker 3") */
  ordinal?: number;
  /** the participant id the cluster was adopted by / created for equals `id` */
  centroid: Float32Array;
  /** calibration used for this speaker's cosine term */
  platt: Platt;
  /** cosine at which calibrated P(same) = 0.8 (the "accept" threshold shown in the debug view; persisted into `VoiceProfile.tauAccept`) */
  tauAccept: number;
  /** total speech seen (ms) from windows credited to this speaker this session (clusters: drives the "enroll this person" trigger) */
  speechMs: number;
  /** windows credited / session samples held (bounded) */
  windows: number;
  sessionSamples: number;
  /** finalized segments attributed to this speaker this session */
  segments: number;
};

export type FusionConfig = {
  thresholds: CertaintyThresholds;
  /** prior mass of the `'new'` hypothesis vs known speakers (default 0.08) */
  newPrior: number;
  /** attributions with p1 ≥ this (or manual) may update profiles/clusters (default 0.9, §5.5) */
  learnMinP1: number;
  /** min provider-label mass before the label term gets full weight */
  labelFullWeightMass: number;
  /** cap on the number of enrolled/clustered session samples per speaker */
  maxSamples: number;
  /** default population calibration used when a speaker has no cross-similarity data */
  defaultPlatt: Platt;
  /** adopt the first created cluster as this (unenrolled) participant instead of creating "Speaker 1" */
  adoptFirstClusterAs?: string;
  /** minimum windows before a cluster may be created from a final segment */
  minWindowsForCluster: number;
};

/** What the runtime asks: attribute the segment `segmentId` that spans `[t0,t1]` audio ms of `sourceId`. */
export type FusionQuery = {
  segmentId: string;
  sourceId: string;
  t0: number;
  t1: number;
  final: boolean;
  providerLabel?: string;
};

/** Per-candidate log-likelihood contributions (all in nats, already tempered) shown by the inspector (§5.5 Debug). */
export type DebugTerms = { profile: number; provider: number; continuity: number; prior: number; total: number };

export type DebugCandidate = Candidate & { terms: DebugTerms; kind: SpeakerKind | 'new' };

export type DebugWindow = {
  id: string;
  t0: number;
  t1: number;
  short: boolean;
  /** cosine against each known speaker's centroid (by speaker id) */
  cos: Record<string, number>;
};

export type SegmentDebug = {
  segmentId: string;
  sourceId: string;
  final: boolean;
  t0: number;
  t1: number;
  providerLabel?: string;
  kind: AttributionKind;
  state: CertaintyState;
  thresholds: CertaintyThresholds;
  /** all candidates (not just the kept top 4) with per-term contributions, sorted by p */
  candidates: DebugCandidate[];
  windows: DebugWindow[];
  /** effective evidence multiplier from window count / short-segment tempering */
  nEff: number;
  temper: number;
  /** speaker whose continuity prior was applied, and the VAD gap that was used (ms) */
  continuityFrom?: string;
  gapMs?: number;
  learned: boolean;
  manual: boolean;
};

export type FusionDecision = {
  kind: AttributionKind;
  /** `undefined` ⇒ unknown / low-certainty neutral bubble (the top candidate is still in `attribution`) */
  speakerId?: string;
  attribution: Attribution;
  state: CertaintyState;
  /** ids of the embedding windows the decision used (for corrections / learning) */
  windowIds: string[];
  /** set when this decision created a new cluster speaker */
  createdSpeakerId?: string;
  debug: SegmentDebug;
};

export type CoocMatrix = {
  labels: string[];
  speakers: string[];
  /** `mass[label][speaker]` weighted co-occurrence mass; Σ over speakers per label = label total */
  mass: Record<string, Record<string, number>>;
  /** normalised P(speaker | label) */
  p: Record<string, Record<string, number>>;
};

export type FusionDebug = {
  speakers: SpeakerInfo[];
  cooc: CoocMatrix;
  /** cosine between speaker centroids: `cos[a][b]` */
  centroidCos: Record<string, Record<string, number>>;
  pendingWindows: number;
};

export type FusionEvents = {
  /** a cluster speaker was created (not fired for an adopted participant) → runtime creates the Participant "Speaker N" */
  speakerCreated: { id: string; ordinal: number };
  /** clusters merged automatically (centroid cosine ≥ merge threshold): `from` is gone, segments should be re-pointed */
  speakersMerged: { from: string; into: string };
  /** speaker list / stats changed (throttle in the UI) */
  changed: undefined;
};

export interface FusionEngineApi {
  readonly config: FusionConfig;
  setThresholds(t: CertaintyThresholds): void;
  /** replaces the enrolled set; (re)calibrates each speaker from samples + cross-similarity */
  setEnrolled(list: EnrolledSpeaker[]): void;
  /** speaker ids that exist (enrolled + clusters) */
  speakerIds(): string[];
  removeSpeaker(id: string): void;
  /** merges `from` into `into` (centroid/samples/co-occurrence/segment memory); idempotent if unknown */
  mergeSpeakers(from: string, into: string): void;

  /** audio events from the per-source pipeline */
  ingestRegion(r: SpeechRegion): void;
  ingestWindow(w: EmbeddingWindow): void;

  /**
   * Fuses evidence for a segment: windows overlapping `[t0 − lead, t1 + trail]` that no earlier *final* of this
   * source consumed (finals consume their windows), provider-label mapping, continuity, `'new'` hypothesis,
   * tempering for ≤2 windows. Interims never consume or learn and are sticky (see spec). Finals may learn (§5.5).
   */
  attribute(q: FusionQuery): FusionDecision;

  /** user reassigned `segmentIds` to `speakerId` (manual, p = 1): bounded online update + co-occurrence update */
  correct(segmentIds: string[], speakerId: string): void;
  /** creates a new cluster speaker from the remembered windows of `segmentIds` (those windows leave their old speaker); returns its id */
  splitOff(fromSpeakerId: string, segmentIds: string[], newSpeakerId?: string): string | undefined;

  /** quick round: while forced, every window ingested is credited to `speakerId` (recency-weighted) and segments attributed over them are `manual` p = 1 */
  forceSpeaker(speakerId: string | undefined): void;
  /** forced speech collected so far for the current forced speaker (ms) */
  forcedSpeechMs(): number;

  speakers(): SpeakerInfo[];
  debugSnapshot(): FusionDebug;
  /** the remembered decision details of a segment (bounded memory) */
  segmentDebug(segmentId: string): SegmentDebug | undefined;
  allSegmentDebug(): SegmentDebug[];
  /** embeddings (per window) the engine remembers for the segment — for "enroll from this" / debug export without audio */
  segmentWindows(segmentId: string): { id: string; t0: number; t1: number; emb: Float32Array }[];

  on<K extends keyof FusionEvents>(event: K, cb: (payload: FusionEvents[K]) => void): () => void;
  reset(): void;
  dispose(): void;
}

// ───────────────────────────── B2: re-training suggestion, quick round, enrollment quality ─────────────────────────────

export type RetrainTrigger = 'lowRate' | 'confusedPair' | 'corrections' | 'newCluster';

export type RollingMetrics = {
  /** share of uncertain+low among the segments of the current rolling window (NaN-free: 0 when empty) */
  lowRate: number;
  /** segments in the rolling window (≤20, ≤5 min) */
  windowSize: number;
  confusedPairs: { a: string; b: string; count: number }[];
  /** manual reassignments in the last 5 minutes */
  corrections: number;
  /** ms of speech per unenrolled cluster speaker */
  clusterSpeech: { speakerId: string; ms: number }[];
  /** `lowRate` before and after the last re-training round (after = undefined until measured) */
  lowRateBefore?: number;
  lowRateAfter?: number;
  /** whether the last round measurably helped (undefined until `lowRateAfter` exists) */
  lastRoundHelped?: boolean;
};

export type Suggestion = {
  id: string;
  trigger: RetrainTrigger;
  /** people involved (the pair, the cluster, or everybody that was low) — the only ones a quick round asks */
  speakerIds: string[];
  /** what to tell the user: retrain, environment (move the phone / reduce noise) or both */
  cause: 'retrain' | 'environment' | 'both';
  environment?: 'level' | 'noise';
  /** the previous round did not improve lowRate within 5 min → recommend join-by-QR for these people instead */
  recommendQr: boolean;
  lowRate: number;
  /** clock ms */
  at: number;
};

export type QuickRoundState = {
  active: boolean;
  /** speakers still to do, current first */
  queue: string[];
  current?: string;
  /** clean speech collected for `current` (ms) and the target (default 6000) */
  collectedMs: number;
  targetMs: number;
  done: string[];
};

export type RetrainActionKind = 'now' | 'later' | 'dismissed';

export interface RetrainMonitorApi {
  /** finalized, non-`source`-attributed segment (call once per final) */
  recordSegment(s: {
    id: string;
    state: CertaintyState;
    top: string;
    runnerUp?: string;
    margin: number;
    /** clock ms */
    at: number;
    sourceExact?: boolean;
  }): void;
  recordCorrection(at: number): void;
  /** per VAD frame / per second level sample: speech-level and noise-floor in dBFS (either may be absent) */
  recordLevel(l: { at: number; speechDb?: number; noiseDb?: number }): void;
  /** called whenever cluster speech totals change */
  recordClusterSpeech(speakerId: string, ms: number): void;
  /** evaluates triggers; returns a *new* suggestion at most once per condition and respects cooldown/mute */
  evaluate(now: number): Suggestion | undefined;
  metrics(now: number): RollingMetrics;
  /** the user answered the banner */
  answer(suggestionId: string, action: RetrainActionKind, now: number): void;
  /** the user chose "Not this session" */
  muteSession(): void;
  /** a quick round finished: remembers lowRateBefore, starts effect tracking */
  roundFinished(now: number, speakerIds: string[]): void;
  reset(): void;
}

/** Enrollment / quick-round recording quality (§5.3): fed with frames and windows, outputs live feedback. */
export type QualityFeedback = {
  state: 'waiting' | 'tooQuiet' | 'noisy' | 'ok';
  /** speech-level dBFS (smoothed) and noise-floor dBFS */
  speechDb?: number;
  noiseDb?: number;
  cleanMs: number;
  targetMs: number;
  done: boolean;
  clipping: boolean;
};

/**
 * The web-side API of the speaker-separation runtime (P3). The UI features (`speakers-enroll`, `attribution`) talk to
 * the running session ONLY through this file: `speakerStore` (reactive UI state), `getSpeakerRuntime()` (imperative
 * handle of the active session) and the pure types. The runtime itself lives in `./runtime.ts` (implements
 * `SpeakerRuntime`, owns the pipelines, fusion engine, retrain monitor, persistence glue).
 */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type {
  CertaintyState,
  FusionDebug,
  FusionEngineApi,
  QuickRoundState,
  RetrainMonitorApi,
  RollingMetrics,
  SegmentDebug,
  SpeakerInfo,
  Suggestion,
} from '@dc/analysis';

export type ModelStatus = 'idle' | 'loading' | 'ready' | 'error';

/** One dot of the certainty timeline (§5.5 session panel). */
export type TimelinePoint = { segmentId: string; at: number; p1: number; margin: number; state: CertaintyState; final: boolean };

export type ModelsState = {
  status: ModelStatus;
  /** 0..1 across all pinned models (VAD + embedder) */
  progress: number;
  error?: string;
  /** which embedder is used (`fp32` or `int8` for low-end devices) and which ORT execution provider the workers run on */
  embedder?: 'fp32' | 'int8';
  provider?: string;
};

export type SpeakerUiState = {
  models: ModelsState;
  /** active session id (undefined while idle) */
  sessionId?: string;
  /** speakers known to the fusion engine (enrolled + clusters), refreshed ≤ 2×/s */
  speakers: SpeakerInfo[];
  metrics: RollingMetrics;
  /** the suggestion currently shown in the banner */
  suggestion?: Suggestion;
  quickRound: QuickRoundState;
  /** last ~300 attributed segments (finals + interims) for the certainty timeline */
  timeline: TimelinePoint[];
  /** bumps when co-occurrence / centroid matrices may have changed */
  rev: number;
};

export const emptyMetrics: RollingMetrics = { lowRate: 0, windowSize: 0, confusedPairs: [], corrections: 0, clusterSpeech: [] };
export const idleQuickRound: QuickRoundState = { active: false, queue: [], collectedMs: 0, targetMs: 6000, done: [] };

export const speakerStore = createStore<SpeakerUiState>(() => ({
  models: { status: 'idle', progress: 0 },
  speakers: [],
  metrics: emptyMetrics,
  quickRound: idleQuickRound,
  timeline: [],
  rev: 0,
}));

export const useSpeakerState = <T,>(selector: (s: SpeakerUiState) => T): T => useStore(speakerStore, selector);

export type ReassignScope = 'this' | 'following';

export type DebugExport = {
  version: 1;
  exportedAt: string;
  sessionId: string;
  language: string;
  engineId: string;
  thresholds: { confidentP1: number; confidentMargin: number; lowP1: number };
  speakers: Omit<SpeakerInfo, 'centroid'>[];
  fusion: Omit<FusionDebug, 'speakers'>;
  metrics: RollingMetrics;
  retrainEvents: unknown[];
  /** per segment: text length only (no audio; text itself is included only when `includeText` was requested) */
  segments: (SegmentDebug & { text?: string; speakerId?: string; attribution: string })[];
};

/** Imperative handle of the ACTIVE session's speaker runtime (undefined when no session / attributor is not the fusion one). */
export interface SpeakerRuntime {
  readonly sessionId: string;
  readonly fusion: FusionEngineApi;
  readonly monitor: RetrainMonitorApi;
  /**
   * Manual correction (§5.4). `'this'` = just this segment; `'following'` = this one and all following segments of the
   * same source up to the first with a different (current) speaker. Updates the transcript (kind 'manual', p = 1),
   * teaches the fusion engine, records the correction for the retrain monitor. Returns the affected segment ids.
   */
  reassign(segmentId: string, speakerId: string, scope: ReassignScope): string[];
  /** merges participant `fromId` into `intoId` (transcript, roster, fusion engine) */
  merge(fromId: string, intoId: string): Promise<void>;
  /** splits the given segments of `fromId` into a new participant "Speaker N"; resolves to the new participant id */
  split(fromId: string, segmentIds: string[]): Promise<string | undefined>;
  /** starts the in-session quick round for exactly these speakers (§5.6 "Now"); captions keep running */
  startQuickRound(speakerIds: string[]): void;
  cancelQuickRound(): void;
  /** answers the banner (persists a `RetrainEvent`) */
  answerSuggestion(action: 'now' | 'later' | 'dismissed' | 'notThisSession'): void;
  /** the debug record of one segment (inspector) */
  segmentDebug(segmentId: string): SegmentDebug | undefined;
  /** builds the debug JSON (§5.5 export); text only when `includeText` */
  exportDebug(includeText?: boolean): DebugExport;
}

let runtime: SpeakerRuntime | undefined;
export const getSpeakerRuntime = (): SpeakerRuntime | undefined => runtime;
/** runtime-internal */
export function setSpeakerRuntime(next: SpeakerRuntime | undefined): void {
  runtime = next;
}

// ───────────────────────── settings keys (settingsStore extras, namespace `attribution.*`) ─────────────────────────
export const ATTRIBUTION_SETTINGS = {
  /** CertaintyThresholds (defaults 0.8 / 0.3 / 0.55) */
  thresholds: 'attribution.thresholds',
  /** boolean: every bubble shows `Anna 0.82 · Ben 0.15 · new 0.03` (§5.5 overlay mode) */
  overlay: 'attribution.overlay',
  /** boolean: master switch for the fusion attributor (default true); off = legacy source attributor */
  enabled: 'attribution.enabled',
  /** 'auto' | 'fp32' | 'int8' embedder choice */
  embedder: 'attribution.embedder',
  /** boolean: user consented to storing voiceprints (set by the enrollment flow) */
  consent: 'attribution.voiceprintConsent',
  /** the pinned participant id marked as "Me" is `Participant.isMe`; no separate key */
} as const;

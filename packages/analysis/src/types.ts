import type { Attribution, AttributionKind, Participant, Source } from '@dc/core';

/** What the attributor sees of a segment (a subset of `Segment`). */
export type AttributionSegment = {
  id: string;
  sourceId: string;
  text: string;
  t0: number;
  t1: number;
  final: boolean;
  providerSpeaker?: string;
};

export type AttributionInput = {
  segment: AttributionSegment;
  source: Source;
  /** provider diarization label for this segment, if any */
  providerLabel?: string;
  /** participants of the running session */
  participants: Participant[];
};

export type AttributionResult = {
  kind: AttributionKind;
  /** `undefined` = unknown speaker (neutral bubble) */
  speakerId?: string;
  attribution: Attribution;
};

export interface Attributor {
  readonly id: string;
  /** Called for every interim and final result (interims get provisional attribution). */
  attribute(input: AttributionInput): AttributionResult | Promise<AttributionResult>;
  /** User reassigned segments; fusion attributors learn from this (§5.4). */
  onCorrection?(segmentIds: string[], speakerId: string): void;
  reset?(): void;
  dispose?(): void;
}

export type AttributorContext = {
  sessionId: string;
  participants: Participant[];
  /** participant that a single un-diarized mic is attributed to */
  primaryParticipantId?: string;
};

export type AttributorFactory = {
  id: string;
  /** highest priority wins; the default source-based attributor is priority 0 */
  priority: number;
  /** return `undefined` to decline (e.g. prerequisites missing) */
  create(ctx: AttributorContext): Attributor | undefined;
};

/** §5.5 certainty states; thresholds are user-tunable. */
export type CertaintyThresholds = { confidentP1: number; confidentMargin: number; lowP1: number };
export type CertaintyState = 'confident' | 'uncertain' | 'low';

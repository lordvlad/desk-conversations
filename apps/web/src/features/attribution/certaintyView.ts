import { certaintyState, type CertaintyState, type CertaintyThresholds } from '@dc/analysis';
import type { Candidate, Segment } from '@dc/core';

export type AttributionFields = Pick<Segment, 'attribution' | 'candidates' | 'p1' | 'margin' | 'speakerId'>;

/**
 * Certainty state of a stored segment (§5.5). Exact (`source`) and manual attributions, segments without any candidate
 * and a single exact candidate are always confident; everything else is classified by the thresholds.
 */
export function segmentCertainty(seg: AttributionFields, thresholds: CertaintyThresholds): CertaintyState {
  if (seg.attribution === 'source' || seg.attribution === 'manual') return 'confident';
  const [first] = seg.candidates;
  if (!first) return 'confident';
  if (seg.candidates.length === 1 && first.evidence.source === 'exact') return 'confident';
  return certaintyState({ candidates: seg.candidates, top: first.speakerId, p1: seg.p1, margin: seg.margin }, thresholds);
}

/** Candidates that name a real speaker (not the `'new'` hypothesis), best first. */
export const speakerCandidates = (candidates: readonly Candidate[]): Candidate[] => candidates.filter((c) => c.speakerId !== 'new');

/**
 * The speaker offered for a one-tap swap on an *uncertain* bubble: the best candidate that is not the current
 * speaker and not `'new'`.
 */
export function runnerUp(seg: Pick<Segment, 'candidates' | 'speakerId'>): Candidate | undefined {
  return speakerCandidates(seg.candidates).find((c) => c.speakerId !== seg.speakerId);
}

/** The two best real speakers offered on a *low* bubble (the "?" chip). */
export const topChoices = (seg: Pick<Segment, 'candidates'>, count = 2): Candidate[] => speakerCandidates(seg.candidates).slice(0, count);

/**
 * `low` bubbles have no side; an `uncertain` bubble without a speaker (the fusion engine withheld it) is treated the
 * same way, because the UI has nobody to attach it to.
 */
export const isNeutral = (state: CertaintyState, speakerId: string | undefined): boolean =>
  state === 'low' || (state === 'uncertain' && speakerId === undefined);

export type NameOf = (speakerId: string) => string;

/** `Anna 0.82 · Ben 0.15 · new 0.03` (overlay mode). */
export function formatCandidates(candidates: readonly Candidate[], nameOf: NameOf, digits = 2): string {
  return candidates.map((c) => `${nameOf(c.speakerId)} ${c.p.toFixed(digits)}`).join(' · ');
}

/** Cluster participants carry an auto-generated name ("Speaker 3"); true while nobody renamed them. */
export function isAutoClusterName(name: string, ordinal: number | undefined): boolean {
  if (ordinal === undefined) return false;
  return new RegExp(`^[^\\d\\s][^\\d]{0,24}\\s+${ordinal}$`).test(name.trim());
}

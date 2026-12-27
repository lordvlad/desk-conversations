import type { DebugTerms, DebugWindow, SegmentDebug } from '@dc/analysis';
import type { Candidate, Segment } from '@dc/core';

export type InspectorRow = Candidate & { terms?: DebugTerms };

/** Number of candidates the inspector lists (§5.5: top 4). */
export const INSPECTOR_CANDIDATES = 4;

/**
 * Candidates of the inspected segment: from the live debug record when there is one (with the per-term
 * log-likelihoods), otherwise the stored attribution of the segment (evidence only).
 */
export function inspectorRows(segment: Pick<Segment, 'candidates'>, debug: SegmentDebug | undefined, limit = INSPECTOR_CANDIDATES): InspectorRow[] {
  if (debug) return debug.candidates.slice(0, limit).map((c) => ({ speakerId: c.speakerId, p: c.p, evidence: c.evidence, terms: c.terms }));
  return segment.candidates.slice(0, limit).map((c) => ({ ...c }));
}

/** `+1.23` / `−0.40` (true minus sign) in nats; `0.00` for zero. */
export function formatNats(v: number): string {
  if (!Number.isFinite(v)) return '–';
  const s = Math.abs(v).toFixed(2);
  if (Number(s) === 0) return '0.00';
  return `${v < 0 ? '−' : '+'}${s}`;
}

/** Window cosines against the known speakers, highest first. */
export function windowCosines(w: Pick<DebugWindow, 'cos'>, limit = 4): { speakerId: string; cos: number }[] {
  return Object.entries(w.cos)
    .map(([speakerId, cos]) => ({ speakerId, cos }))
    .filter((e) => Number.isFinite(e.cos))
    .sort((a, b) => b.cos - a.cos)
    .slice(0, limit);
}

/** Audio ms → `1.5 s`. */
export const formatSeconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

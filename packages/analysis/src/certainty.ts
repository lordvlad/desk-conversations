import type { Attribution, AttributionKind } from '@dc/core';
import type { CertaintyState, CertaintyThresholds } from './types';

/** §5.5 defaults; all three are user-tunable in Advanced settings. */
export const DEFAULT_THRESHOLDS: CertaintyThresholds = { confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.55 };

/** Minimum p1 for online profile/cluster updates from unattended attributions. */
export const LEARN_MIN_P1 = 0.9;

/**
 * - `confident`: p1 ≥ confidentP1 and margin ≥ confidentMargin
 * - `low`: p1 < lowP1
 * - `uncertain`: everything in between (including a high p1 with a small margin)
 */
export function certaintyState(a: Attribution, t: CertaintyThresholds = DEFAULT_THRESHOLDS): CertaintyState {
  if (a.p1 >= t.confidentP1 && a.margin >= t.confidentMargin) return 'confident';
  if (a.p1 < t.lowP1) return 'low';
  return 'uncertain';
}

/** Online learning uses only segments with p1 ≥ 0.9 or ones the user corrected manually (§5.5). */
export function canLearnFrom(a: Attribution, kind: AttributionKind): boolean {
  return kind === 'manual' || a.p1 >= LEARN_MIN_P1;
}

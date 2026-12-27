import type { FusionConfig, Platt } from '../speakers/contracts';
import { DEFAULT_THRESHOLDS, LEARN_MIN_P1 } from '../certainty';

/**
 * Population calibration `logit P(same | cos) = a·cos + b` used for cluster speakers and for enrolled speakers
 * without cross-similarity data. Initial guess for WeSpeaker ResNet34 windows (P(same) = 0.5 at cos ≈ 0.32);
 * tune it from the measured same/different cosine distributions of the real embedder — this is the ONE place.
 */
export const DEFAULT_PLATT: Platt = { a: 14, b: -4.5 };

/** Config defaults (DESIGN §5.5 / design notes). `createFusionEngine` copies this object; never mutate it. */
export const DEFAULT_FUSION_CONFIG: FusionConfig = {
  thresholds: DEFAULT_THRESHOLDS,
  newPrior: 0.08,
  learnMinP1: LEARN_MIN_P1,
  labelFullWeightMass: 3,
  maxSamples: 64,
  defaultPlatt: DEFAULT_PLATT,
  minWindowsForCluster: 2,
};

/** Fixed algorithm constants (not user-facing config). */
export const FUSION_TUNING = {
  /** n_eff = min(evidenceCap, 1 + evidenceStep·(n−1)) */
  evidenceCap: 6,
  evidenceStep: 0.6,
  /** temper(n) = temper[min(n, 3)] — ≤ 2 windows are tempered toward uniform */
  temper: [0, 0.5, 0.75, 1] as readonly number[],
  /** Dirichlet pseudo-count per speaker (and for the `'new'` slot) of the provider-label mapping */
  providerAlpha: 0.5,
  /** P(same speaker as the previous final): `stayNear` up to `gapNearMs`, linear in log-gap down to `stayFar` at `gapFarMs` */
  stayNear: 0.95,
  stayFar: 0.45,
  gapNearMs: 150,
  gapFarMs: 4000,
  /** candidate windows of a segment: centre ∈ [t0 − leadMs, t1 + trailMs] (engines report t0 late and t1 at arrival) */
  leadMs: 1200,
  trailMs: 250,
  /** session samples decay by this factor per newly added session sample (recency weighting) */
  sessionDecay: 0.97,
  /** weight of samples that come from manual corrections / quick-round forced windows */
  manualWeight: 2,
  /** weight of `short` windows (tail windows / short regions) as profile samples */
  shortWindowWeight: 0.5,
  /** weight of the enrolled centroid anchor sample relative to the enrolled samples, and when there are no samples */
  anchorFraction: 0.25,
  anchorMinWeight: 1,
  anchorOnlyWeight: 4,
  /** an enrolled profile never evicts below this many session samples */
  minSessionSamples: 8,
  /** windows of an unresolved final also enter the pending pool when the `'new'` hypothesis holds at least this posterior */
  poolNewP: 0.2,
  /** pending pool (windows of unresolved finals) */
  poolMax: 200,
  poolLinkCos: 0.45,
  poolMinWindows: 4,
  poolMinRegions: 2,
  poolMinSpeechMs: 6000,
  /** wall-clock ms after which a pending window expires (bounds memory, voices drift) */
  poolTtlMs: 20 * 60_000,
  /** a pending group whose centroid is this likely (P(same)) the same as an existing speaker is not turned into a cluster */
  poolKnownP: 0.5,
  /** a pending window is absorbed by a cluster at P(same) ≥ learnMinP1 while no other known speaker reaches this */
  absorbOtherP: 0.5,
  /** clusters whose centroid cosine reaches this merge automatically */
  clusterMergeCos: 0.8,
  /** bounded memory */
  segmentMemory: 800,
  windowMemoryMs: 10 * 60_000,
  ledgerMax: 5000,
  /** P(same) default threshold for `similarPairs`: "sounds similar" when calibrated P(same) of the centroid pair ≥ this */
  similarPairP: 0.2,
  /** calibration regulariser pseudo-count and the `tauAccept` probability */
  plattPriorWeight: 20,
  tauAcceptP: 0.8,
} as const;

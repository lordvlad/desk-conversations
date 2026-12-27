import { DEFAULT_THRESHOLDS, type CertaintyThresholds } from '@dc/analysis';

export type ThresholdKey = keyof CertaintyThresholds;

/** Allowed range of every threshold (the sliders use these) and the minimum gap `lowP1` keeps below `confidentP1`. */
export const THRESHOLD_BOUNDS: Record<ThresholdKey, { min: number; max: number }> = {
  confidentP1: { min: 0.5, max: 0.99 },
  confidentMargin: { min: 0.05, max: 0.9 },
  lowP1: { min: 0.2, max: 0.9 },
};
export const THRESHOLD_STEP = 0.01;
export const MIN_P1_GAP = 0.05;

const round2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** `lowP1 < confidentP1` (with a gap) and every value inside its bounds. */
export function validateThresholds(t: CertaintyThresholds): boolean {
  for (const key of Object.keys(THRESHOLD_BOUNDS) as ThresholdKey[]) {
    const v = t[key];
    const b = THRESHOLD_BOUNDS[key];
    if (!Number.isFinite(v) || v < b.min - 1e-9 || v > b.max + 1e-9) return false;
  }
  return t.lowP1 <= t.confidentP1 - MIN_P1_GAP + 1e-9;
}

/**
 * What a slider may reach right now: `confidentP1` may not drop below `lowP1 + gap`, `lowP1` may not rise above
 * `confidentP1 − gap`.
 */
export function thresholdRange(t: CertaintyThresholds, key: ThresholdKey): { min: number; max: number } {
  const b = THRESHOLD_BOUNDS[key];
  if (key === 'confidentP1') return { min: Math.max(b.min, round2(t.lowP1 + MIN_P1_GAP)), max: b.max };
  if (key === 'lowP1') return { min: b.min, max: Math.min(b.max, round2(t.confidentP1 - MIN_P1_GAP)) };
  return b;
}

/** Sets one threshold; the value is clamped so the result always satisfies `validateThresholds`. */
export function setThreshold(t: CertaintyThresholds, key: ThresholdKey, value: number): CertaintyThresholds {
  const { min, max } = thresholdRange(t, key);
  const v = round2(clamp(Number.isFinite(value) ? value : DEFAULT_THRESHOLDS[key], min, max));
  return { ...t, [key]: v };
}

/** Parses whatever is in the settings extra: missing/garbled/inconsistent values fall back to the defaults. */
export function sanitizeThresholds(raw: unknown): CertaintyThresholds {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_THRESHOLDS;
  const r = raw as Record<string, unknown>;
  const pick = (key: ThresholdKey): number => {
    const v = r[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_THRESHOLDS[key];
  };
  const parsed: CertaintyThresholds = {
    confidentP1: pick('confidentP1'),
    confidentMargin: pick('confidentMargin'),
    lowP1: pick('lowP1'),
  };
  return validateThresholds(parsed) ? parsed : DEFAULT_THRESHOLDS;
}

export const isDefaultThresholds = (t: CertaintyThresholds): boolean =>
  t.confidentP1 === DEFAULT_THRESHOLDS.confidentP1 &&
  t.confidentMargin === DEFAULT_THRESHOLDS.confidentMargin &&
  t.lowP1 === DEFAULT_THRESHOLDS.lowP1;

import { describe, expect, test } from 'bun:test';
import { DEFAULT_THRESHOLDS } from '@dc/analysis';
import { MIN_P1_GAP, isDefaultThresholds, sanitizeThresholds, setThreshold, thresholdRange, validateThresholds } from './thresholds';

describe('thresholds', () => {
  test('defaults are valid and recognised', () => {
    expect(validateThresholds(DEFAULT_THRESHOLDS)).toBe(true);
    expect(isDefaultThresholds(DEFAULT_THRESHOLDS)).toBe(true);
    expect(isDefaultThresholds({ ...DEFAULT_THRESHOLDS, lowP1: 0.5 })).toBe(false);
  });

  test('lowP1 must stay below confidentP1 by the gap', () => {
    expect(validateThresholds({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.8 })).toBe(false);
    expect(validateThresholds({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.75 })).toBe(true);
    expect(validateThresholds({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.76 })).toBe(false);
  });

  test('setThreshold clamps against the other threshold', () => {
    const up = setThreshold(DEFAULT_THRESHOLDS, 'lowP1', 0.95);
    expect(up.lowP1).toBeCloseTo(DEFAULT_THRESHOLDS.confidentP1 - MIN_P1_GAP, 10);
    expect(validateThresholds(up)).toBe(true);
    const down = setThreshold(DEFAULT_THRESHOLDS, 'confidentP1', 0.5);
    expect(down.confidentP1).toBeCloseTo(DEFAULT_THRESHOLDS.lowP1 + MIN_P1_GAP, 10);
    expect(validateThresholds(down)).toBe(true);
  });

  test('setThreshold clamps to the absolute bounds and rounds to 0.01', () => {
    expect(setThreshold(DEFAULT_THRESHOLDS, 'confidentMargin', 5).confidentMargin).toBe(0.9);
    expect(setThreshold(DEFAULT_THRESHOLDS, 'confidentMargin', -1).confidentMargin).toBe(0.05);
    expect(setThreshold(DEFAULT_THRESHOLDS, 'confidentMargin', 0.337).confidentMargin).toBe(0.34);
    expect(setThreshold(DEFAULT_THRESHOLDS, 'confidentMargin', Number.NaN).confidentMargin).toBe(DEFAULT_THRESHOLDS.confidentMargin);
  });

  test('thresholdRange reflects the constraint', () => {
    expect(thresholdRange(DEFAULT_THRESHOLDS, 'confidentP1').min).toBeCloseTo(0.6, 10);
    expect(thresholdRange(DEFAULT_THRESHOLDS, 'lowP1').max).toBeCloseTo(0.75, 10);
    expect(thresholdRange(DEFAULT_THRESHOLDS, 'confidentMargin')).toEqual({ min: 0.05, max: 0.9 });
  });

  test('sanitize falls back on garbage and inconsistent stores', () => {
    expect(sanitizeThresholds(undefined)).toBe(DEFAULT_THRESHOLDS);
    expect(sanitizeThresholds('x')).toBe(DEFAULT_THRESHOLDS);
    expect(sanitizeThresholds({ confidentP1: 0.7, lowP1: 0.7, confidentMargin: 0.3 })).toBe(DEFAULT_THRESHOLDS);
    expect(sanitizeThresholds({ confidentP1: 0.9, confidentMargin: 0.4, lowP1: 0.5 })).toEqual({
      confidentP1: 0.9,
      confidentMargin: 0.4,
      lowP1: 0.5,
    });
    // a single missing key falls back to its default
    expect(sanitizeThresholds({ confidentP1: 0.9 })).toEqual({ ...DEFAULT_THRESHOLDS, confidentP1: 0.9 });
    expect(sanitizeThresholds({ confidentP1: 'high' })).toEqual(DEFAULT_THRESHOLDS);
  });
});

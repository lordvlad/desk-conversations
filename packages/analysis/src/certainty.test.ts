import { describe, expect, test } from 'bun:test';
import type { Attribution } from '@dc/core';
import { canLearnFrom, certaintyState, DEFAULT_THRESHOLDS } from './certainty';

const att = (p1: number, margin: number): Attribution => ({ candidates: [], top: 'a', p1, margin });

describe('certaintyState (§5.5)', () => {
  test('confident needs p1 ≥ 0.8 and margin ≥ 0.3 (inclusive)', () => {
    expect(certaintyState(att(0.8, 0.3))).toBe('confident');
    expect(certaintyState(att(0.95, 0.9))).toBe('confident');
    expect(certaintyState(att(0.79, 0.5))).toBe('uncertain');
    expect(certaintyState(att(0.9, 0.29))).toBe('uncertain');
  });

  test('low is p1 < 0.55 regardless of margin; 0.55 itself is uncertain', () => {
    expect(certaintyState(att(0.549, 0.5))).toBe('low');
    expect(certaintyState(att(0.55, 0.1))).toBe('uncertain');
    expect(certaintyState(att(0.2, 0))).toBe('low');
  });

  test('custom thresholds are honoured', () => {
    const t = { confidentP1: 0.6, confidentMargin: 0.1, lowP1: 0.3 };
    expect(certaintyState(att(0.6, 0.1), t)).toBe('confident');
    expect(certaintyState(att(0.35, 0.05), t)).toBe('uncertain');
    expect(certaintyState(att(0.29, 0.05), t)).toBe('low');
    expect(DEFAULT_THRESHOLDS).toEqual({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.55 });
  });
});

describe('canLearnFrom', () => {
  test('requires p1 ≥ 0.9 unless manually corrected', () => {
    expect(canLearnFrom(att(0.9, 0.8), 'cluster')).toBe(true);
    expect(canLearnFrom(att(0.899, 0.8), 'profile')).toBe(false);
    expect(canLearnFrom(att(0.3, 0.1), 'manual')).toBe(true);
  });
});

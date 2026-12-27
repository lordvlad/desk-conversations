import { describe, expect, test } from 'bun:test';
import type { SegmentDebug } from '@dc/analysis';
import type { Candidate } from '@dc/core';
import { formatNats, inspectorRows, windowCosines } from './inspect';

const terms = { profile: 1.2, provider: 0.3, continuity: -0.1, prior: -2.5, total: -1.1 };
const stored: Candidate[] = [1, 2, 3, 4, 5].map((n) => ({ speakerId: `s${n}`, p: 1 / 5, evidence: { windows: n } }));

describe('inspectorRows', () => {
  test('uses the stored attribution without a debug record (top 4)', () => {
    const rows = inspectorRows({ candidates: stored }, undefined);
    expect(rows.map((r) => r.speakerId)).toEqual(['s1', 's2', 's3', 's4']);
    expect(rows[0]!.terms).toBeUndefined();
  });

  test('prefers the debug record and carries the terms', () => {
    const debug = {
      candidates: [{ speakerId: 'x', p: 0.9, evidence: { windows: 3, profileCos: 0.7 }, terms, kind: 'enrolled' }],
    } as unknown as SegmentDebug;
    const rows = inspectorRows({ candidates: stored }, debug);
    expect(rows).toEqual([{ speakerId: 'x', p: 0.9, evidence: { windows: 3, profileCos: 0.7 }, terms }]);
  });
});

describe('formatNats', () => {
  test('signs, minus glyph and zero', () => {
    expect(formatNats(1.234)).toBe('+1.23');
    expect(formatNats(-0.4)).toBe('−0.40');
    expect(formatNats(0)).toBe('0.00');
    expect(formatNats(-0.001)).toBe('0.00');
    expect(formatNats(Number.NaN)).toBe('–');
  });
});

describe('windowCosines', () => {
  test('sorted descending, limited, non-finite dropped', () => {
    const out = windowCosines({ cos: { a: 0.2, b: 0.8, c: Number.NaN, d: 0.5, e: 0.1, f: 0.9 } }, 3);
    expect(out).toEqual([
      { speakerId: 'f', cos: 0.9 },
      { speakerId: 'b', cos: 0.8 },
      { speakerId: 'd', cos: 0.5 },
    ]);
  });
});

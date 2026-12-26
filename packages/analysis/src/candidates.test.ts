import { describe, expect, test } from 'bun:test';
import type { Candidate } from '@dc/core';
import { buildAttribution } from './candidates';

const c = (speakerId: string, p: number): Candidate => ({ speakerId, p, evidence: { windows: 3 } });

describe('buildAttribution', () => {
  test('sorts descending, renormalises to Σp = 1 and reports top/p1/margin', () => {
    const a = buildAttribution([c('b', 1), c('a', 3), c('new', 1)]);
    expect(a.candidates.map((x) => x.speakerId)).toEqual(['a', 'b', 'new']);
    expect(a.candidates.map((x) => x.p)).toEqual([0.6, 0.2, 0.2]);
    expect(a.top).toBe('a');
    expect(a.p1).toBeCloseTo(0.6);
    expect(a.margin).toBeCloseTo(0.4);
    expect(a.candidates.reduce((s, x) => s + x.p, 0)).toBeCloseTo(1);
  });

  test('keeps the top N and renormalises over the kept ones only', () => {
    const a = buildAttribution([c('a', 0.4), c('b', 0.3), c('c', 0.2), c('d', 0.05), c('e', 0.05)], 4);
    expect(a.candidates.map((x) => x.speakerId)).toEqual(['a', 'b', 'c', 'd']);
    expect(a.candidates.reduce((s, x) => s + x.p, 0)).toBeCloseTo(1);
    expect(a.candidates[0]!.p).toBeCloseTo(0.4 / 0.95);
  });

  test('a single candidate has margin = p1 = 1', () => {
    const a = buildAttribution([c('a', 0.2)]);
    expect(a).toMatchObject({ top: 'a', p1: 1, margin: 1 });
  });

  test('all-zero scores become uniform; ties keep input order', () => {
    const a = buildAttribution([c('x', 0), c('y', 0), c('z', 0)]);
    expect(a.candidates.map((x) => x.speakerId)).toEqual(['x', 'y', 'z']);
    for (const cand of a.candidates) expect(cand.p).toBeCloseTo(1 / 3);
    expect(a.margin).toBeCloseTo(0);
  });

  test('negative / NaN scores count as zero and the input is untouched', () => {
    const raw = [c('a', -1), c('b', Number.NaN), c('d', 2)];
    const a = buildAttribution(raw);
    expect(a.top).toBe('d');
    expect(a.p1).toBe(1);
    expect(raw[0]!.p).toBe(-1);
  });

  test('preserves evidence and rejects an empty list', () => {
    const a = buildAttribution([{ speakerId: 'a', p: 1, evidence: { source: 'exact', windows: 0 } }]);
    expect(a.candidates[0]!.evidence).toEqual({ source: 'exact', windows: 0 });
    expect(() => buildAttribution([])).toThrow();
  });
});

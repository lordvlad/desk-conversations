import { describe, expect, test } from 'bun:test';
import { DEFAULT_THRESHOLDS } from '@dc/analysis';
import type { Candidate } from '@dc/core';
import {
  formatCandidates,
  isAutoClusterName,
  isNeutral,
  runnerUp,
  segmentCertainty,
  topChoices,
  type AttributionFields,
} from './certaintyView';

const cand = (speakerId: string, p: number, extra: Candidate['evidence'] = { windows: 2 }): Candidate => ({ speakerId, p, evidence: extra });

const seg = (over: Partial<AttributionFields> & { candidates: Candidate[] }): AttributionFields => ({
  attribution: 'profile',
  speakerId: over.candidates[0]?.speakerId,
  p1: over.candidates[0]?.p ?? 1,
  margin: (over.candidates[0]?.p ?? 1) - (over.candidates[1]?.p ?? 0),
  ...over,
});

describe('segmentCertainty', () => {
  test('confident / uncertain / low by thresholds', () => {
    expect(segmentCertainty(seg({ candidates: [cand('a', 0.9), cand('b', 0.1)] }), DEFAULT_THRESHOLDS)).toBe('confident');
    expect(segmentCertainty(seg({ candidates: [cand('a', 0.7), cand('b', 0.3)] }), DEFAULT_THRESHOLDS)).toBe('uncertain');
    // high p1 but a small margin is uncertain
    expect(segmentCertainty(seg({ candidates: [cand('a', 0.82), cand('b', 0.18)], margin: 0.2 }), DEFAULT_THRESHOLDS)).toBe('uncertain');
    expect(segmentCertainty(seg({ candidates: [cand('a', 0.4), cand('b', 0.35), cand('c', 0.25)] }), DEFAULT_THRESHOLDS)).toBe('low');
  });

  test('custom thresholds change the class', () => {
    const s = seg({ candidates: [cand('a', 0.7), cand('b', 0.2), cand('c', 0.1)] });
    expect(segmentCertainty(s, DEFAULT_THRESHOLDS)).toBe('uncertain');
    expect(segmentCertainty(s, { confidentP1: 0.65, confidentMargin: 0.3, lowP1: 0.5 })).toBe('confident');
    expect(segmentCertainty(s, { confidentP1: 0.95, confidentMargin: 0.3, lowP1: 0.75 })).toBe('low');
  });

  test('source, manual, empty and exact-single candidates are confident', () => {
    const weak = [cand('a', 0.3), cand('b', 0.3)];
    expect(segmentCertainty(seg({ candidates: weak, attribution: 'source' }), DEFAULT_THRESHOLDS)).toBe('confident');
    expect(segmentCertainty(seg({ candidates: weak, attribution: 'manual' }), DEFAULT_THRESHOLDS)).toBe('confident');
    expect(segmentCertainty(seg({ candidates: [] }), DEFAULT_THRESHOLDS)).toBe('confident');
    expect(segmentCertainty(seg({ candidates: [cand('a', 1, { source: 'exact', windows: 0 })], p1: 0.2 }), DEFAULT_THRESHOLDS)).toBe('confident');
  });
});

describe('candidate helpers', () => {
  const candidates = [cand('a', 0.5), cand('new', 0.3), cand('b', 0.15), cand('c', 0.05)];

  test('runnerUp skips the current speaker and the new-speaker hypothesis', () => {
    expect(runnerUp({ candidates, speakerId: 'a' })?.speakerId).toBe('b');
    expect(runnerUp({ candidates, speakerId: 'b' })?.speakerId).toBe('a');
    expect(runnerUp({ candidates: [cand('a', 1)], speakerId: 'a' })).toBeUndefined();
  });

  test('topChoices returns the best two real speakers', () => {
    expect(topChoices({ candidates }).map((c) => c.speakerId)).toEqual(['a', 'b']);
    expect(topChoices({ candidates: [cand('new', 1)] })).toEqual([]);
  });

  test('isNeutral: low always, uncertain only without a speaker', () => {
    expect(isNeutral('low', 'a')).toBe(true);
    expect(isNeutral('uncertain', undefined)).toBe(true);
    expect(isNeutral('uncertain', 'a')).toBe(false);
    expect(isNeutral('confident', undefined)).toBe(false);
  });

  test('formatCandidates renders the overlay line', () => {
    const names: Record<string, string> = { a: 'Anna', b: 'Ben', new: 'new' };
    expect(formatCandidates([cand('a', 0.82), cand('b', 0.15), cand('new', 0.03)], (id) => names[id] ?? id)).toBe('Anna 0.82 · Ben 0.15 · new 0.03');
    expect(formatCandidates([cand('a', 0.5)], () => 'X', 1)).toBe('X 0.5');
  });
});

describe('isAutoClusterName', () => {
  test('matches "<word> <ordinal>" only for the cluster ordinal', () => {
    expect(isAutoClusterName('Speaker 3', 3)).toBe(true);
    expect(isAutoClusterName('Sprecher:in 12', 12)).toBe(true);
    expect(isAutoClusterName('Speaker 3', 4)).toBe(false);
    expect(isAutoClusterName('Anna', 3)).toBe(false);
    expect(isAutoClusterName('Speaker 3', undefined)).toBe(false);
  });
});

import { describe, expect, test } from 'bun:test';
import { DEFAULT_PLATT } from './defaults';
import { fitPlatt, logit, plattProb, sigmoid, tauFor } from './platt';
import { Synth } from './testkit';

const gaussians = (synth: Synth, n: number, mean: number, sd: number): number[] =>
  Array.from({ length: n }, () => mean + sd * synth.gauss());

describe('fitPlatt', () => {
  test('recovers the separation of well-separated same/different cosines', () => {
    const synth = new Synth(11, 4);
    const pos = gaussians(synth, 300, 0.65, 0.1);
    const neg = gaussians(synth, 300, 0.05, 0.1);
    const p = fitPlatt(pos, neg);
    expect(p.a).toBeGreaterThan(18); // pulled toward the prior (14) by the ridge, but clearly steeper
    // the midpoint of the two distributions is the P = 0.5 point
    expect(tauFor(p, 0.5)).toBeGreaterThan(0.3);
    expect(tauFor(p, 0.5)).toBeLessThan(0.4);
    expect(plattProb(p, 0.65)).toBeGreaterThan(0.95);
    expect(plattProb(p, 0.05)).toBeLessThan(0.05);
  });

  test('is a calibrated log-likelihood ratio: balanced classes give P = 0.5 where the densities cross', () => {
    const synth = new Synth(5, 4);
    // 1 positive per 5 negatives must not shift the crossing point (balanced prior)
    const p1 = fitPlatt(gaussians(synth, 100, 0.6, 0.1), gaussians(synth, 100, 0.1, 0.1));
    const p2 = fitPlatt(gaussians(synth, 100, 0.6, 0.1), gaussians(synth, 500, 0.1, 0.1));
    expect(Math.abs(tauFor(p1, 0.5) - tauFor(p2, 0.5))).toBeLessThan(0.05);
  });

  test('returns the prior unchanged without negatives (or without positives)', () => {
    const prior = { a: 9, b: -3 };
    expect(fitPlatt([0.7, 0.6, 0.8], [], prior)).toEqual(prior);
    expect(fitPlatt([], [0.1, 0.2], prior)).toEqual(prior);
    expect(fitPlatt([], [])).toEqual(DEFAULT_PLATT);
  });

  test('few samples stay near the prior, many samples move away from it', () => {
    const synth = new Synth(3, 4);
    const prior = { a: 14, b: -4.5 };
    const few = fitPlatt([0.7, 0.75], [0.0, 0.05], prior);
    const many = fitPlatt(gaussians(synth, 300, 0.7, 0.05), gaussians(synth, 300, 0.0, 0.05), prior);
    const dist = (p: { a: number; b: number }) => Math.abs(p.a - prior.a) + Math.abs(p.b - prior.b);
    expect(dist(few)).toBeLessThan(dist(many));
    expect(few.a).toBeGreaterThanOrEqual(1);
  });

  test('a stays inside [1, 100] even for perfectly separable data', () => {
    const p = fitPlatt(Array(50).fill(0.9), Array(50).fill(0));
    expect(p.a).toBeLessThanOrEqual(100);
    expect(p.a).toBeGreaterThan(14);
  });
});

describe('platt helpers', () => {
  test('tauFor inverts plattProb; logit inverts sigmoid; sigmoid is stable', () => {
    const p = { a: 14, b: -4.5 };
    for (const prob of [0.2, 0.5, 0.8, 0.95]) expect(plattProb(p, tauFor(p, prob))).toBeCloseTo(prob, 10);
    expect(logit(sigmoid(1.7))).toBeCloseTo(1.7, 10);
    expect(sigmoid(-800)).toBe(0);
    expect(sigmoid(800)).toBe(1);
  });
});

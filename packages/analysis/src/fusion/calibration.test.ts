import { describe, expect, test } from 'bun:test';
import { cosine, norm } from '../vec';
import { buildProfileFromEmbeddings, calibrateEnrolled, pairwiseSimilarity, similarPairs } from './calibration';
import { DEFAULT_PLATT } from './defaults';
import { plattProb, tauFor } from './platt';
import { Synth } from './testkit';

describe('buildProfileFromEmbeddings', () => {
  test('keeps everything when under the cap; centroid is the unit mean direction', () => {
    const synth = new Synth(31);
    const proto = synth.proto();
    const embs = Array.from({ length: 10 }, () => synth.sample(proto));
    const p = buildProfileFromEmbeddings(embs);
    expect(p.samples).toHaveLength(10);
    expect(norm(p.centroid)).toBeCloseTo(1, 5);
    expect(cosine(p.centroid, proto)).toBeGreaterThan(0.95);
  });

  test('bounded and diverse: at most maxSamples distinct inputs, deterministic, spread wider than the head of the list', () => {
    const synth = new Synth(32);
    const proto = synth.proto();
    const embs = Array.from({ length: 80 }, () => synth.sample(proto));
    const p = buildProfileFromEmbeddings(embs, 24);
    expect(p.samples).toHaveLength(24);
    expect(buildProfileFromEmbeddings(embs, 24).samples.map((s) => s[0])).toEqual(p.samples.map((s) => s[0]));
    const meanPair = (xs: Float32Array[]) => {
      let s = 0;
      let n = 0;
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++, n++) s += cosine(xs[i]!, xs[j]!);
      return s / n;
    };
    expect(meanPair(p.samples)).toBeLessThan(meanPair(embs.slice(0, 24)));
  });

  test('the least central tail is never picked, so one noise window is not protected', () => {
    const synth = new Synth(33);
    const proto = synth.proto();
    const embs = Array.from({ length: 60 }, () => synth.sample(proto));
    const outlier = synth.proto();
    embs.push(outlier);
    const p = buildProfileFromEmbeddings(embs, 24);
    expect(p.samples.some((s) => cosine(s, outlier) > 0.999)).toBe(false);
  });
});

describe('calibrateEnrolled / similarPairs', () => {
  test('a lone enrolled person gets the default calibration (no negatives)', () => {
    const synth = new Synth(41);
    const a = synth.enrolled('a', synth.proto());
    const cal = calibrateEnrolled([a])['a']!;
    expect(cal.platt).toEqual(DEFAULT_PLATT);
    expect(cal.tauAccept).toBeCloseTo(tauFor(DEFAULT_PLATT, 0.8), 10);
    expect(cal.crossMax).toBe(0);
    expect(cal.selfMean).toBeGreaterThan(0.4);
  });

  test('two people: tauAccept sits between cross-similarity and self-similarity', () => {
    const synth = new Synth(42);
    const people = [synth.enrolled('a', synth.proto(), 20), synth.enrolled('b', synth.proto(), 20)];
    const cal = calibrateEnrolled(people);
    for (const id of ['a', 'b']) {
      const c = cal[id]!;
      expect(c.tauAccept).toBeGreaterThan(c.crossMax);
      expect(c.tauAccept).toBeLessThan(c.selfMean);
      expect(plattProb(c.platt, c.selfMean)).toBeGreaterThan(0.8);
      expect(plattProb(c.platt, c.crossMax)).toBeLessThan(0.5);
    }
  });

  test('a confusable pair is flagged, a clearly different one is not; the default threshold is P(same) = 0.2', () => {
    const synth = new Synth(43);
    const pa = synth.proto();
    const pb = new Float32Array(pa.length);
    const other = synth.proto();
    for (let i = 0; i < pa.length; i++) pb[i] = 0.8 * pa[i]! + 0.6 * other[i]!;
    const people = [
      synth.enrolled('a', pa),
      synth.enrolled('b', pb), // cos(pa, pb) ≈ 0.8
      synth.enrolled('c', synth.proto()),
    ];
    const pairs = similarPairs(people);
    expect(pairs.map((p) => `${p.a}-${p.b}`)).toEqual(['a-b']);
    expect(pairs[0]!.cos).toBeGreaterThan(tauFor(DEFAULT_PLATT, 0.2));
    expect(similarPairs(people, 0.99)).toEqual([]);
    const m = pairwiseSimilarity(people);
    expect(m['a']!['a']).toBe(1);
    expect(m['a']!['b']).toBeCloseTo(m['b']!['a']!, 10);
    expect(m['a']!['b']).toBeCloseTo(pairs[0]!.cos, 10);
  });
});

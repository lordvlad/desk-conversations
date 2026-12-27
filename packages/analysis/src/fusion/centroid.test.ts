import { describe, expect, test } from 'bun:test';
import { cosine } from '../vec';
import { OnlineCentroid } from './centroid';

const unit = (x: number, y: number): Float32Array => {
  const n = Math.hypot(x, y);
  return new Float32Array([x / n, y / n, 0]);
};

describe('OnlineCentroid', () => {
  test('mean direction of the samples, L2-normalised; empty gives the zero vector', () => {
    const c = new OnlineCentroid({ maxSamples: 8, decay: 1 });
    expect([...c.centroid]).toEqual([]);
    c.add(unit(1, 0));
    c.add(unit(0, 1));
    expect(c.centroid[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(c.centroid[1]).toBeCloseTo(Math.SQRT1_2, 5);
  });

  test('recency weighting: the newer sample pulls harder (decay per session sample)', () => {
    const c = new OnlineCentroid({ maxSamples: 8, decay: 0.5 });
    c.add(unit(1, 0));
    c.add(unit(0, 1));
    // weights 0.5 and 1 → direction (0.5, 1)
    expect(cosine(c.centroid, unit(0.5, 1))).toBeGreaterThan(0.99999);
  });

  test('the cap evicts the oldest session samples first and never the protected ones', () => {
    const c = new OnlineCentroid({ maxSamples: 10, decay: 1 });
    for (let i = 0; i < 4; i++) c.addProtected(unit(1, 0));
    for (let i = 0; i < 20; i++) c.add(unit(0, 1));
    expect(c.protectedSize).toBe(4);
    expect(c.sessionSize).toBe(8); // cap 10 − 4 protected = 6, but at least `minSessionSamples` (8)
    // protected weight 4 vs session weight 8
    expect(cosine(c.centroid, unit(4, 8))).toBeGreaterThan(0.99999);
  });

  test('session samples are tagged so a correction can take them back out', () => {
    const c = new OnlineCentroid({ maxSamples: 16, decay: 1 });
    c.addProtected(unit(1, 0));
    c.add(unit(0, 1), 1, 'w1');
    c.add(unit(0, 1), 1, 'w2');
    expect(c.removeTagged(new Set(['w1', 'nope']))).toBe(1);
    expect(c.sessionSize).toBe(1);
    expect(c.removeTagged(new Set(['w2']))).toBe(1);
    expect(c.centroid[0]).toBeCloseTo(1, 6);
  });

  test('absorb takes over all samples (merge) or only the session ones (profile replaced)', () => {
    const a = new OnlineCentroid({ maxSamples: 16, decay: 1 });
    const b = new OnlineCentroid({ maxSamples: 16, decay: 1 });
    b.addProtected(unit(1, 0));
    b.add(unit(0, 1));
    a.absorb(b);
    expect(a.sessionSize).toBe(2);
    const c = new OnlineCentroid({ maxSamples: 16, decay: 1 });
    c.absorb(b, false);
    expect(c.sessionSize).toBe(1);
    expect(c.protectedSize).toBe(0);
  });
});

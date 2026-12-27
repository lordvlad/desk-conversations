import { describe, expect, test } from 'bun:test';
import type { VoiceFrame } from '../speakers/contracts';
import { LevelTracker, percentileSorted, rmsToDb } from './levels';

const SEC = 1000;
const db = (d: number): number => 10 ** (d / 20);

function fill(t: LevelTracker, fromS: number, toS: number, speechDb: number, noiseDb: number): void {
  for (let s = fromS; s < toS; s++) t.record({ at: s * SEC, speechDb, noiseDb });
}

describe('LevelTracker.compare', () => {
  test('steady levels: no change', () => {
    const t = new LevelTracker();
    fill(t, 0, 400, -30, -60);
    expect(t.compare(400 * SEC)).toEqual({ changed: undefined, deltaDb: 0, at: undefined });
  });

  test('speech level shifted by 7 dB: level change with signed delta and onset', () => {
    const t = new LevelTracker();
    fill(t, 0, 340, -30, -60);
    fill(t, 340, 400, -37, -60);
    const c = t.compare(400 * SEC);
    expect(c.changed).toBe('level');
    expect(c.deltaDb).toBeCloseTo(-7, 5);
    expect(c.at).toBe(340 * SEC);
  });

  test('5.9 dB is below the 6 dB level threshold, 6 dB is not', () => {
    const a = new LevelTracker();
    fill(a, 0, 340, -30, -60);
    fill(a, 340, 400, -35.9, -60);
    expect(a.compare(400 * SEC).changed).toBeUndefined();
    const b = new LevelTracker();
    fill(b, 0, 340, -30, -60);
    fill(b, 340, 400, -36, -60);
    expect(b.compare(400 * SEC).changed).toBe('level');
  });

  test('noise floor shifted by ≥ 8 dB: noise change (also upwards)', () => {
    const t = new LevelTracker();
    fill(t, 0, 340, -30, -60);
    fill(t, 340, 400, -30, -50);
    const c = t.compare(400 * SEC);
    expect(c).toMatchObject({ changed: 'noise', at: 340 * SEC });
    expect(c.deltaDb).toBeCloseTo(10, 5);
    const small = new LevelTracker();
    fill(small, 0, 340, -30, -60);
    fill(small, 340, 400, -30, -52.5);
    expect(small.compare(400 * SEC).changed).toBeUndefined();
  });

  test('both exceeding: the larger exceedance wins', () => {
    const t = new LevelTracker();
    fill(t, 0, 340, -30, -60);
    fill(t, 340, 400, -37, -40); // level 7/6 = 1.17, noise 20/8 = 2.5
    expect(t.compare(400 * SEC).changed).toBe('noise');
  });

  test('needs ≥ 30 baseline samples and ≥ 5 recent samples', () => {
    const few = new LevelTracker();
    fill(few, 0, 29, -30, -60); // 29 baseline samples
    fill(few, 29, 89, -45, -60);
    expect(few.compare(88 * SEC).changed).toBeUndefined();
    const enough = new LevelTracker();
    fill(enough, 0, 30, -30, -60);
    fill(enough, 30, 90, -45, -60);
    expect(enough.compare(90 * SEC).changed).toBe('level');
    const noRecent = new LevelTracker();
    fill(noRecent, 0, 100, -30, -60);
    expect(noRecent.compare(300 * SEC).changed).toBeUndefined();
  });

  test('a shift that is already part of the baseline is no longer a change', () => {
    const t = new LevelTracker();
    fill(t, 0, 100, -30, -60);
    fill(t, 100, 400, -40, -60);
    expect(t.compare(400 * SEC).changed).toBeUndefined();
  });

  test('missing series are skipped independently; out-of-order samples are sorted', () => {
    const t = new LevelTracker();
    for (let s = 399; s >= 0; s--) t.record({ at: s * SEC, speechDb: s >= 340 ? -40 : -30 });
    expect(t.compare(400 * SEC)).toMatchObject({ changed: 'level', at: 340 * SEC });
    expect(t.size().noise).toBe(0);
  });

  test('reset forgets everything', () => {
    const t = new LevelTracker();
    fill(t, 0, 340, -30, -60);
    fill(t, 340, 400, -40, -60);
    t.reset();
    expect(t.size()).toEqual({ level: 0, noise: 0 });
    expect(t.compare(400 * SEC).changed).toBeUndefined();
  });
});

describe('LevelTracker.feedFrame', () => {
  const frame = (t: number, speech: boolean, rms: number): VoiceFrame => ({ t, speech, p: speech ? 1 : 0, rms });

  test('noise floor = 10th percentile of the second\'s non-speech frames; speech frames do not leak into it', () => {
    const t = new LevelTracker();
    const second = (s: number, floorDb: number): void => {
      for (let i = 0; i < 10; i++) t.feedFrame(s * 1000 + i * 32, frame(0, true, 0.3));
      // non-speech frames floor..floor+9 dBFS: 10th percentile = floor + 0.9
      for (let i = 0; i < 10; i++) t.feedFrame(s * 1000 + 400 + i * 32, frame(0, false, db(floorDb + i)));
    };
    for (let s = 0; s < 340; s++) second(s, -60);
    for (let s = 340; s < 400; s++) second(s, -50);
    t.flush();
    expect(t.size()).toEqual({ level: 400, noise: 400 });
    const c = t.compare(400 * SEC);
    expect(c.changed).toBe('noise');
    expect(c.deltaDb).toBeCloseTo(10, 3);
  });

  test('a second without enough frames yields no sample for that series', () => {
    const t = new LevelTracker();
    t.feedFrame(0, frame(0, true, 0.1));
    t.feedFrame(32, frame(32, true, 0.1));
    for (let i = 0; i < 4; i++) t.feedFrame(64 + i * 32, frame(0, false, 0.001));
    t.flush();
    expect(t.size()).toEqual({ level: 0, noise: 0 });
  });

  test('drives the change detector like per-second samples', () => {
    const t = new LevelTracker();
    const second = (s: number, speechDb: number): void => {
      for (let i = 0; i < 10; i++) t.feedFrame(s * 1000 + i * 32, frame(0, true, db(speechDb)));
      for (let i = 0; i < 10; i++) t.feedFrame(s * 1000 + 400 + i * 32, frame(0, false, db(-60)));
    };
    for (let s = 0; s < 340; s++) second(s, -30);
    for (let s = 340; s < 400; s++) second(s, -38);
    t.flush();
    const c = t.compare(400 * SEC);
    expect(c.changed).toBe('level');
    expect(c.deltaDb).toBeCloseTo(-8, 3);
    expect(c.at).toBe(340 * SEC);
  });
});

describe('helpers', () => {
  test('percentileSorted interpolates and rmsToDb floors silence', () => {
    expect(percentileSorted([0, 10], 0.5)).toBe(5);
    expect(percentileSorted([1, 2, 3, 4, 5], 0.1)).toBeCloseTo(1.4);
    expect(percentileSorted([], 0.5)).toBeNaN();
    expect(rmsToDb(1)).toBe(0);
    expect(rmsToDb(0)).toBe(-100);
  });
});

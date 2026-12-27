import { describe, expect, test } from 'bun:test';
import type { QualityFeedback } from '@dc/analysis';
import { levelFraction, qualityView } from './quality';

const fb = (over: Partial<QualityFeedback>): QualityFeedback => ({
  state: 'waiting',
  cleanMs: 0,
  targetMs: 6000,
  done: false,
  clipping: false,
  ...over,
});

describe('qualityView', () => {
  test('maps each tracker state to its chip', () => {
    expect(qualityView(fb({ state: 'waiting' })).state).toBe('waiting');
    expect(qualityView(fb({ state: 'tooQuiet' }))).toMatchObject({ state: 'tooQuiet', color: 'yellow' });
    expect(qualityView(fb({ state: 'noisy' }))).toMatchObject({ state: 'noisy', color: 'orange' });
    expect(qualityView(fb({ state: 'ok' }))).toMatchObject({ state: 'ok', color: 'green' });
  });

  test('done wins over the live state', () => {
    expect(qualityView(fb({ state: 'noisy', done: true, cleanMs: 6000 })).state).toBe('done');
  });

  test('progress fraction and seconds are clamped to the target', () => {
    expect(qualityView(fb({ cleanMs: 1500 }))).toMatchObject({ fraction: 0.25, seconds: 1, targetSeconds: 6 });
    expect(qualityView(fb({ cleanMs: 9000 }))).toMatchObject({ fraction: 1, seconds: 6 });
    expect(qualityView(fb({ targetMs: 0, cleanMs: 10 })).fraction).toBe(1);
  });

  test('clipping is reported separately from the state', () => {
    expect(qualityView(fb({ state: 'ok', clipping: true }))).toMatchObject({ state: 'ok', clipping: true });
  });
});

describe('levelFraction', () => {
  test('maps −60…0 dBFS to 0…1 and clamps', () => {
    expect(levelFraction(-60)).toBe(0);
    expect(levelFraction(-30)).toBeCloseTo(0.5);
    expect(levelFraction(0)).toBe(1);
    expect(levelFraction(-100)).toBe(0);
    expect(levelFraction(6)).toBe(1);
    expect(levelFraction(Number.NaN)).toBe(0);
  });
});

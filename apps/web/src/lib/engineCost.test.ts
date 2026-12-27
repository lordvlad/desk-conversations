import { describe, expect, test } from 'bun:test';
import { engineCost, formatUsd } from './engineCost';

describe('engineCost', () => {
  test('multiplies the per-minute price by the number of parallel sources', () => {
    const c = engineCost({ perMinuteUsd: 0.0077 }, 4)!;
    expect(c.sources).toBe(4);
    expect(c.totalPerMinuteUsd).toBeCloseTo(0.0308, 6);
    expect(c.totalPerHourUsd).toBeCloseTo(1.848, 6);
  });
  test('clamps the source count to at least one and ignores unknown prices', () => {
    expect(engineCost({ perMinuteUsd: 0.01 }, 0)!.sources).toBe(1);
    expect(engineCost({ perMinuteUsd: 0.01 }, 2.9)!.sources).toBe(2);
    expect(engineCost(undefined, 3)).toBeUndefined();
    expect(engineCost({ perMinuteUsd: 0 }, 3)).toBeUndefined();
    expect(engineCost({ perMinuteUsd: Number.NaN }, 3)).toBeUndefined();
  });
  test('formats with the UI locale', () => {
    expect(formatUsd(0.0077, 'en')).toBe('$0.0077');
    expect(formatUsd(1.848, 'en')).toBe('$1.85');
    expect(formatUsd(0.0077, 'de')).toContain('0,0077');
  });
});

import { describe, expect, test } from 'bun:test';
import { usagePercent } from './storage';

describe('usagePercent', () => {
  test('ratio in percent, capped at 100', () => {
    expect(usagePercent(50, 200)).toBe(25);
    expect(usagePercent(300, 200)).toBe(100);
  });
  test('unknown or invalid quota/usage gives 0', () => {
    expect(usagePercent(10, 0)).toBe(0);
    expect(usagePercent(-5, 100)).toBe(0);
    expect(usagePercent(Number.NaN, 100)).toBe(0);
  });
});

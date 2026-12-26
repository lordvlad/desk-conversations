import { describe, expect, test } from 'bun:test';
import { MAX_FLASH_HZ, flashRateHz, planFlash } from './flash';

describe('planFlash', () => {
  test('flashes at no more than 3 Hz', () => {
    const plan = planFlash('flash', false);
    expect(plan.kind).toBe('flash');
    expect(flashRateHz(plan)).toBeLessThanOrEqual(MAX_FLASH_HZ);
    expect(flashRateHz(plan)).toBeGreaterThan(0);
  });

  test('auto follows the reduced-motion preference; explicit modes ignore it', () => {
    expect(planFlash('auto', false).kind).toBe('flash');
    expect(planFlash('auto', true).kind).toBe('steady');
    expect(planFlash('steady', false).kind).toBe('steady');
    // an explicit "flash" is the user's own choice, but it is still rate-limited
    expect(flashRateHz(planFlash('flash', true))).toBeLessThanOrEqual(MAX_FLASH_HZ);
  });

  test('a steady plan never animates', () => {
    expect(flashRateHz(planFlash('steady', false))).toBe(0);
  });

  test('total flashing time stays short (at most a few seconds)', () => {
    for (const mode of ['auto', 'flash', 'steady'] as const) expect(planFlash(mode, false).durationMs).toBeLessThanOrEqual(3000);
  });
});

import { describe, expect, test } from 'bun:test';
import { SOUND_CATEGORIES, categoryDef } from '@dc/alerts';
import {
  DEFAULT_FLASH_COLOR,
  MAX_ALIASES,
  defaultNameConfig,
  defaultSoundConfig,
  sanitizeAliases,
  sanitizeFlashConfig,
  sanitizeNameConfig,
  sanitizeSoundConfig,
} from './config';

describe('alerts settings sanitising (persisted values come from localStorage and may be garbage)', () => {
  test('defaults for missing/garbage input', () => {
    expect(sanitizeNameConfig(undefined)).toEqual(defaultNameConfig());
    expect(sanitizeNameConfig('x')).toEqual(defaultNameConfig());
    expect(sanitizeSoundConfig(42)).toEqual(defaultSoundConfig());
    expect(sanitizeFlashConfig(null).color).toBe(DEFAULT_FLASH_COLOR);
  });

  test('aliases are trimmed, de-duplicated case-insensitively and capped', () => {
    expect(sanitizeAliases([' Anna ', 'anna', 'ANNA', '', 3, 'Annie'])).toEqual(['Anna', 'Annie']);
    expect(sanitizeAliases(Array.from({ length: 50 }, (_, i) => `n${i}`))).toHaveLength(MAX_ALIASES);
    expect(sanitizeAliases('nope')).toEqual([]);
  });

  test('enums and booleans fall back to defaults when invalid', () => {
    const c = sanitizeNameConfig({ enabled: 'yes', scheme: 'klingon', sensitivity: 'loose', name: '  Jörg ', flash: false });
    expect(c.enabled).toBe(false);
    expect(c.scheme).toBe('auto');
    expect(c.sensitivity).toBe('loose');
    expect(c.name).toBe('Jörg');
    expect(c.flash).toBe(false);
  });

  test('sound thresholds and hold times are clamped, every category is present', () => {
    const c = sanitizeSoundConfig({ categories: { dog: { enabled: false, threshold: 5, holdMs: -1 }, alarm: { threshold: 'x' } } });
    expect(Object.keys(c.categories).sort()).toEqual(SOUND_CATEGORIES.map((d) => d.id).sort());
    expect(c.categories.dog).toEqual({ enabled: false, threshold: 0.95, holdMs: 1000 });
    expect(c.categories.alarm.threshold).toBe(categoryDef('alarm').defaultThreshold);
  });

  test('flash colour must be #rrggbb', () => {
    expect(sanitizeFlashConfig({ color: '#FF0000' }).color).toBe('#ff0000');
    expect(sanitizeFlashConfig({ color: 'red' }).color).toBe(DEFAULT_FLASH_COLOR);
    expect(sanitizeFlashConfig({ color: 'url(javascript:x)' }).color).toBe(DEFAULT_FLASH_COLOR);
    expect(sanitizeFlashConfig({ mode: 'strobe' }).mode).toBe('auto');
  });
});

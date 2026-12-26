import { describe, expect, test } from 'bun:test';
import { defaultSessionTitle, formatDateTime, formatDuration, sessionDurationMs, splitDuration } from './format';

const at = Date.UTC(2026, 11, 26, 14, 5);

describe('formatDateTime / defaultSessionTitle', () => {
  test('uses the given locale and zone', () => {
    const de = formatDateTime(at, 'de', 'UTC');
    expect(de).toContain('2026');
    expect(de).toContain('26');
    expect(de).toContain('14:05');
    const en = formatDateTime(at, 'en-GB', 'UTC');
    expect(en).toBe('26 Dec 2026, 14:05');
  });

  test('wraps the formatted date into the localized title', () => {
    const en = defaultSessionTitle((date) => `Conversation ${date}`, at, 'en-GB', 'UTC');
    expect(en).toBe('Conversation 26 Dec 2026, 14:05');
    expect(defaultSessionTitle((date) => `Gespräch vom ${date}`, at, 'de', 'UTC')).toStartWith('Gespräch vom ');
  });
});

describe('splitDuration', () => {
  test('splits and floors', () => {
    expect(splitDuration(0)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
    expect(splitDuration(59_999)).toEqual({ hours: 0, minutes: 0, seconds: 59 });
    expect(splitDuration(3_965_000)).toEqual({ hours: 1, minutes: 6, seconds: 5 });
    expect(splitDuration(-5)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
  });
});

describe('formatDuration', () => {
  test('picks the largest meaningful units', () => {
    const digits = (s: string) => s.match(/\d+/g);
    expect(digits(formatDuration(3_900_000, 'en'))).toEqual(['1', '5']);
    expect(digits(formatDuration(3_600_000, 'en'))).toEqual(['1']);
    expect(digits(formatDuration(12 * 60_000 + 30_000, 'en'))).toEqual(['12']);
    expect(digits(formatDuration(40_000, 'en'))).toEqual(['40']);
  });
});

describe('sessionDurationMs', () => {
  test('needs an end', () => {
    expect(sessionDurationMs({ startedAt: 1000 })).toBeUndefined();
    expect(sessionDurationMs({ startedAt: 1000, endedAt: 4000 })).toBe(3000);
    expect(sessionDurationMs({ startedAt: 5000, endedAt: 4000 })).toBe(0);
  });
});

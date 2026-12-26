import { describe, expect, test } from 'bun:test';
import { formatTimestamp, isoDuration, splitLowConfidence } from './format';

describe('formatTimestamp', () => {
  test('m:ss below an hour', () => {
    expect(formatTimestamp(0)).toBe('0:00');
    expect(formatTimestamp(999)).toBe('0:00');
    expect(formatTimestamp(5_000)).toBe('0:05');
    expect(formatTimestamp(65_400)).toBe('1:05');
    expect(formatTimestamp(59 * 60_000 + 59_999)).toBe('59:59');
  });
  test('h:mm:ss from one hour', () => {
    expect(formatTimestamp(3_600_000)).toBe('1:00:00');
    expect(formatTimestamp(3_600_000 + 61_000)).toBe('1:01:01');
    expect(formatTimestamp(10 * 3_600_000)).toBe('10:00:00');
  });
  test('garbage input is 0:00', () => {
    expect(formatTimestamp(-5)).toBe('0:00');
    expect(formatTimestamp(Number.NaN)).toBe('0:00');
  });
});

describe('isoDuration', () => {
  test('machine readable form', () => {
    expect(isoDuration(0)).toBe('PT0S');
    expect(isoDuration(42_000)).toBe('PT42S');
    expect(isoDuration(60_000)).toBe('PT1M');
    expect(isoDuration(3_723_000)).toBe('PT1H2M3S');
  });
});

describe('splitLowConfidence', () => {
  test('marks only words below the threshold and keeps punctuation/spacing', () => {
    const parts = splitLowConfidence('Hello, brave new world.', [
      { text: 'Hello', confidence: 0.95 },
      { text: 'brave', confidence: 0.3 },
      { text: 'new', confidence: 0.9 },
      { text: 'world', confidence: 0.59 },
    ]);
    expect(parts).toEqual([
      { text: 'Hello, ', low: false },
      { text: 'brave', low: true },
      { text: ' new ', low: false },
      { text: 'world', low: true },
      { text: '.', low: false },
    ]);
    expect(parts!.map((p) => p.text).join('')).toBe('Hello, brave new world.');
  });
  test('nothing low, no words or unmatched words → undefined (render plain)', () => {
    expect(splitLowConfidence('a b', [{ text: 'a', confidence: 0.9 }, { text: 'b' }])).toBeUndefined();
    expect(splitLowConfidence('a b', undefined)).toBeUndefined();
    expect(splitLowConfidence('edited text', [{ text: 'original', confidence: 0.1 }])).toBeUndefined();
  });
  test('words must appear in order', () => {
    expect(splitLowConfidence('b a', [{ text: 'a', confidence: 0.1 }, { text: 'b', confidence: 0.1 }])).toBeUndefined();
  });
  test('adjacent low words merge into one span', () => {
    expect(
      splitLowConfidence('so very bad', [
        { text: 'so', confidence: 0.9 },
        { text: 'very', confidence: 0.2 },
        { text: 'bad', confidence: 0.2 },
      ]),
    ).toEqual([
      { text: 'so ', low: false },
      { text: 'very bad', low: true },
    ]);
  });
});

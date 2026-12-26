import { describe, expect, test } from 'bun:test';
import { UNKNOWN_COLORS, speakerColors } from './speakerStyle';

describe('speakerColors', () => {
  test('palette colours reference the CSS variables (index wraps at 8)', () => {
    expect(speakerColors('palette:3')).toEqual({ bg: 'var(--dc-speaker-3-bg)', fg: 'var(--dc-speaker-3-fg)' });
    expect(speakerColors('palette:9')).toEqual({ bg: 'var(--dc-speaker-1-bg)', fg: 'var(--dc-speaker-1-fg)' });
  });
  test('custom hex gets a readable text colour', () => {
    expect(speakerColors('#FFFF00')).toEqual({ bg: '#ffff00', fg: '#000000' });
    expect(speakerColors('#102030')).toEqual({ bg: '#102030', fg: '#ffffff' });
    expect(speakerColors('#fa0')).toEqual({ bg: '#ffaa00', fg: '#000000' });
  });
  test('missing or malformed colour is the neutral unknown colour', () => {
    expect(speakerColors(undefined)).toBe(UNKNOWN_COLORS);
    expect(speakerColors('')).toBe(UNKNOWN_COLORS);
    expect(speakerColors('red')).toBe(UNKNOWN_COLORS);
    expect(speakerColors('url(x)')).toBe(UNKNOWN_COLORS);
  });
});

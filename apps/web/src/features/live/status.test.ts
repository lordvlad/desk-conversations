import { describe, expect, test } from 'bun:test';
import type { SessionStatus } from '../../session/status';
import { errorMessage, formatLatencySeconds, isRunning, liveStatus, meterFraction } from './status';

const src = (state: SessionStatus['sources'][string]['state']) => ({ id: 'm', label: 'Mic', kind: 'mic' as const, state });

describe('liveStatus', () => {
  test('non-live phases map to themselves', () => {
    for (const phase of ['idle', 'starting', 'paused', 'stopping', 'error'] as const) {
      expect(liveStatus({ phase, sources: {} })).toBe(phase);
    }
  });
  test('live with connected sources is live', () => {
    expect(liveStatus({ phase: 'live', sources: { m: src('live') } })).toBe('live');
    expect(liveStatus({ phase: 'live', sources: {} })).toBe('live');
  });
  test('a reconnecting or connecting source shows through; a failed one wins', () => {
    expect(liveStatus({ phase: 'live', sources: { m: src('live'), g: src('reconnecting') } })).toBe('reconnecting');
    expect(liveStatus({ phase: 'live', sources: { m: src('connecting') } })).toBe('starting');
    expect(liveStatus({ phase: 'live', sources: { m: src('reconnecting'), g: src('error') } })).toBe('error');
  });
  test('isRunning', () => {
    expect(isRunning('live')).toBe(true);
    expect(isRunning('paused')).toBe(true);
    expect(isRunning('starting')).toBe(false);
  });
});

describe('errorMessage', () => {
  const known = new Set(['errors:engine.network', 'errors:audio.not-allowed']);
  const exists = (k: string) => known.has(k);
  test('uses the scoped catalog key when it exists', () => {
    expect(errorMessage({ code: 'network', message: 'x', scope: 'engine' }, exists).key).toBe('errors:engine.network');
    expect(errorMessage({ code: 'not-allowed', message: 'x', scope: 'audio' }, exists).key).toBe('errors:audio.not-allowed');
  });
  test('the same code under the other scope is not borrowed', () => {
    expect(errorMessage({ code: 'not-allowed', message: 'm', scope: 'engine' }, exists)).toEqual({
      key: 'errors:engine.unknown',
      params: { message: 'm' },
    });
  });
  test('unknown codes fall back to the generic message with the raw text', () => {
    expect(errorMessage({ code: 'weird', message: 'boom', scope: 'audio' }, exists)).toEqual({
      key: 'errors:engine.unknown',
      params: { message: 'boom' },
    });
  });
});

describe('formatLatencySeconds', () => {
  test('one decimal in the locale', () => {
    expect(formatLatencySeconds(800, 'en')).toBe('0.8');
    expect(formatLatencySeconds(800, 'de')).toBe('0,8');
    expect(formatLatencySeconds(12_340, 'en')).toBe('12.3');
  });
  test('hidden without a measurement', () => {
    expect(formatLatencySeconds(undefined, 'en')).toBeUndefined();
    expect(formatLatencySeconds(Number.NaN, 'en')).toBeUndefined();
    expect(formatLatencySeconds(-1, 'en')).toBeUndefined();
  });
});

describe('meterFraction', () => {
  test('maps −60…0 dB onto 0…1 and clamps', () => {
    expect(meterFraction(-100)).toBe(0);
    expect(meterFraction(-60)).toBe(0);
    expect(meterFraction(-30)).toBe(0.5);
    expect(meterFraction(0)).toBe(1);
    expect(meterFraction(6)).toBe(1);
    expect(meterFraction(Number.NaN)).toBe(0);
  });
});

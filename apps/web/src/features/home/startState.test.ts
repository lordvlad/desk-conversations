import { describe, expect, test } from 'bun:test';
import { compatReasonText, startMode } from './startState';

const base = { phase: 'idle', localStarting: false, micSupported: true, engineUsable: true } as const;

describe('startMode', () => {
  test('idle with mic and engine is ready', () => {
    expect(startMode(base)).toBe('ready');
  });

  test('a running session offers to continue', () => {
    for (const phase of ['live', 'paused', 'starting'] as const) expect(startMode({ ...base, phase })).toBe('continue');
  });

  test('our own start stays a loading Start button even though the session phase becomes "starting"', () => {
    expect(startMode({ ...base, phase: 'starting', localStarting: true })).toBe('starting');
  });

  test('missing microphone API or unusable engine blocks starting', () => {
    expect(startMode({ ...base, micSupported: false })).toBe('blocked');
    expect(startMode({ ...base, engineUsable: false })).toBe('blocked');
  });

  test('a failed or stopping session does not block a new start', () => {
    expect(startMode({ ...base, phase: 'error' })).toBe('ready');
    expect(startMode({ ...base, phase: 'stopping' })).toBe('ready');
  });

  test('a running session wins over blocked checks', () => {
    expect(startMode({ ...base, phase: 'live', engineUsable: false })).toBe('continue');
  });
});

describe('compatReasonText', () => {
  test('maps known codes to catalog keys', () => {
    expect(compatReasonText({ code: 'unsupported', message: 'x' })).toEqual({ ns: 'errors', key: 'engine.unsupported' });
    expect(compatReasonText({ code: 'no-track-input', message: 'x' })).toEqual({
      ns: 'home',
      key: 'compat.reasons.no-track-input',
    });
  });
  test('unknown codes keep the engine-provided message', () => {
    expect(compatReasonText({ code: 'needs-gpu', message: 'GPU required' })).toEqual({ raw: 'GPU required' });
  });
});

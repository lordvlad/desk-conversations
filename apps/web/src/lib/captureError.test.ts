import { describe, expect, test } from 'bun:test';
import errorsDe from '../locales/de/errors.json';
import errors from '../locales/en/errors.json';
import { captureErrorKey } from './captureError';

describe('captureErrorKey', () => {
  test('maps known audio and engine codes to their own messages', () => {
    expect(captureErrorKey('audio', 'not-allowed')).toBe('audio.not-allowed');
    expect(captureErrorKey('audio', 'not-found')).toBe('audio.not-found');
    expect(captureErrorKey('engine', 'language-not-installed')).toBe('engine.language-not-installed');
    expect(captureErrorKey('engine', 'unknownEngine')).toBe('engine.unknownEngine');
  });

  test('falls back for unknown codes', () => {
    expect(captureErrorKey('engine', 'weird')).toBe('engine.unknown');
    expect(captureErrorKey('engine', undefined)).toBe('engine.unknown');
    expect(captureErrorKey('audio', 'weird')).toBe('generic');
  });

  test('does not treat Object.prototype members as codes', () => {
    expect(captureErrorKey('engine', 'toString')).toBe('engine.unknown');
    expect(captureErrorKey('audio', 'constructor')).toBe('generic');
  });

  test('every mapped key exists in both catalogs', () => {
    for (const code of Object.keys(errors.audio)) {
      expect(Object.hasOwn(errorsDe.audio, code)).toBe(true);
    }
    for (const code of Object.keys(errors.engine)) {
      expect(Object.hasOwn(errorsDe.engine, code)).toBe(true);
    }
  });
});

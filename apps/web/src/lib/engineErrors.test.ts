import { describe, expect, test } from 'bun:test';
import { resolveEngineErrorKey } from './engineErrors';

describe('resolveEngineErrorKey', () => {
  const has = (...keys: string[]) => (k: string) => keys.includes(k);
  test('prefers the engine namespace, then the shared cloud one, then the built-in', () => {
    const all = has('deepgram:errors.auth', 'cloud:errors.auth', 'errors:engine.auth');
    expect(resolveEngineErrorKey('auth', 'deepgram', all)).toBe('deepgram:errors.auth');
    expect(resolveEngineErrorKey('auth', 'openai', all)).toBe('cloud:errors.auth');
    expect(resolveEngineErrorKey('network', 'openai', has('errors:engine.network'))).toBe('errors:engine.network');
  });
  test('unknown codes fall back to the generic message', () => {
    expect(resolveEngineErrorKey('weird', 'deepgram', has())).toBe('errors:engine.unknown');
    expect(resolveEngineErrorKey('weird', undefined, has())).toBe('errors:engine.unknown');
  });
});

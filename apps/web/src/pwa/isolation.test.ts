import { describe, expect, test } from 'bun:test';
import { deriveIsolationState, toIsolationInfo, type IsolationFacts } from './isolation';

const facts = (over: Partial<IsolationFacts> = {}): IsolationFacts => ({
  secureContext: true,
  swSupported: true,
  swDisabled: false,
  crossOriginIsolated: false,
  sharedArrayBuffer: false,
  swControlled: false,
  registrationFailed: false,
  reloadPending: false,
  reloadedOnce: false,
  ...over,
});

describe('deriveIsolationState', () => {
  test('isolated wins over everything else', () => {
    expect(deriveIsolationState(facts({ crossOriginIsolated: true, registrationFailed: true, reloadedOnce: true }))).toBe('isolated');
  });
  test('insecure context precedes service-worker problems', () => {
    expect(deriveIsolationState(facts({ secureContext: false, swSupported: false }))).toBe('insecure-context');
  });
  test('no service worker support or ?nosw', () => {
    expect(deriveIsolationState(facts({ swSupported: false }))).toBe('no-service-worker');
    expect(deriveIsolationState(facts({ swDisabled: true }))).toBe('no-service-worker');
  });
  test('registration failure', () => {
    expect(deriveIsolationState(facts({ registrationFailed: true }))).toBe('sw-registration-failed');
  });
  test('first visit waits for the SW and its single reload', () => {
    expect(deriveIsolationState(facts())).toBe('reloading');
    expect(deriveIsolationState(facts({ reloadPending: true, reloadedOnce: true }))).toBe('reloading');
  });
  test('still not isolated after the one reload is a terminal failure state', () => {
    expect(deriveIsolationState(facts({ reloadedOnce: true, swControlled: true }))).toBe('not-isolated-after-reload');
  });
});

describe('toIsolationInfo', () => {
  test('mirrors the facts and only includes swVersion when known', () => {
    const info = toIsolationInfo(facts({ crossOriginIsolated: true, sharedArrayBuffer: true, swControlled: true }));
    expect(info).toEqual({ state: 'isolated', crossOriginIsolated: true, sharedArrayBuffer: true, swControlled: true });
    expect('swVersion' in info).toBe(false);
    expect(toIsolationInfo(facts(), 'abc123').swVersion).toBe('abc123');
  });
});

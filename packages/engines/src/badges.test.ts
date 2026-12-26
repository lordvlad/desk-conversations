import { describe, expect, test } from 'bun:test';
import { detectRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { capabilityBadges, engineCompatibility } from './badges';
import type { Capability, SttEngine } from './types';

const env = (patch: Partial<RuntimeEnv> = {}): RuntimeEnv => ({ ...detectRuntimeEnv({}), platform: 'web', ...patch });
const cap = (patch: Partial<Capability> = {}): Capability => ({
  streaming: true,
  interim: true,
  diarization: 'none',
  wordTimestamps: false,
  trackInput: true,
  maxConcurrentSessions: 4,
  auth: ['none'],
  backend: 'never',
  platforms: ['web', 'android', 'ios'],
  offline: false,
  languages: 'dynamic',
  ...patch,
});

describe('capabilityBadges', () => {
  test('free in-browser engine with guests', () => {
    expect(capabilityBadges(cap(), env())).toEqual(['interim', 'guests']);
  });

  test('offline local engine without interim', () => {
    expect(capabilityBadges(cap({ offline: true, interim: false, maxConcurrentSessions: 1 }), env())).toEqual(['offline', 'noGuests']);
  });

  test('cloud engine: key, speaker labels, relay, timestamps, session limit', () => {
    const c = cap({ auth: ['apiKey'], diarization: 'streaming', backend: 'tokenMint', wordTimestamps: true, maxSessionMinutes: 180 });
    expect(capabilityBadges(c, env())).toEqual(['speakerLabels', 'needsKey', 'needsRelay', 'interim', 'guests', 'wordTimestamps', 'sessionLimit']);
  });

  test('the native app talks to the provider directly (no relay badge)', () => {
    const c = cap({ auth: ['apiKey'], backend: 'proxy' });
    expect(capabilityBadges(c, env({ isNative: true, platform: 'android' }))).not.toContain('needsRelay');
    expect(capabilityBadges(c, env())).toContain('needsRelay');
  });

  test('oauth-only, app-only, key-or-oauth, optional credentials', () => {
    expect(capabilityBadges(cap({ auth: ['oauth'] }), env())).toContain('needsOAuth');
    const both = capabilityBadges(cap({ auth: ['apiKey', 'oauth'] }), env());
    expect(both).toContain('needsKey');
    expect(both).not.toContain('needsOAuth');
    expect(capabilityBadges(cap({ platforms: ['android', 'ios'] }), env())).toContain('appOnly');
    const optional = capabilityBadges(cap({ auth: ['none', 'apiKey'] }), env());
    expect(optional).not.toContain('needsKey');
  });

  test('guests need both track input and more than one session', () => {
    expect(capabilityBadges(cap({ trackInput: false }), env())).toContain('noGuests');
    expect(capabilityBadges(cap({ maxConcurrentSessions: 1 }), env())).toContain('noGuests');
  });
});

describe('engineCompatibility', () => {
  const engine = (c: Capability, unavailable?: { code: string; message: string }): SttEngine => ({
    id: 'e',
    label: 'Engine E',
    capabilities: () => c,
    unavailableReason: unavailable ? () => unavailable : undefined,
    configSchema: { type: 'object', properties: {} },
    open: async () => {
      throw new Error('unused');
    },
  });

  test('compatible when nothing is needed', () => {
    expect(engineCompatibility(engine(cap()), env())).toEqual({ ok: true, reasons: [] });
  });

  test('wrong platform', () => {
    const r = engineCompatibility(engine(cap({ platforms: ['android'] })), env());
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.code)).toEqual(['platform']);
  });

  test('engine-reported unavailability keeps its own code and message', () => {
    const r = engineCompatibility(engine(cap(), { code: 'unsupported', message: 'No SpeechRecognition' }), env());
    expect(r.reasons).toEqual([{ code: 'unsupported', message: 'No SpeechRecognition' }]);
  });

  test('track input and parallel session needs', () => {
    const e = engine(cap({ trackInput: false, maxConcurrentSessions: 1 }));
    expect(engineCompatibility(e, env(), { trackInput: false, sessions: 1 }).ok).toBe(true);
    const r = engineCompatibility(e, env(), { trackInput: true, sessions: 3 });
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.code)).toEqual(['no-track-input', 'too-many-sessions']);
    expect(engineCompatibility(engine(cap({ maxConcurrentSessions: 2 })), env(), { sessions: 2 }).ok).toBe(true);
  });

  test('several reasons accumulate', () => {
    const r = engineCompatibility(engine(cap({ platforms: ['ios'], trackInput: false }), { code: 'x', message: 'y' }), env(), { trackInput: true });
    expect(r.reasons.map((x) => x.code)).toEqual(['platform', 'x', 'no-track-input']);
  });
});

import { describe, expect, test } from 'bun:test';
import { detectRuntimeEnv } from '@dc/core';
import type { Capability, SttEngine } from '@dc/engines';
import { defaultSettings } from '@dc/store';
import { audioTransportMode, buildReport, engineRow } from './diagnosticsData';

const env = detectRuntimeEnv({
  navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36', hardwareConcurrency: 8 },
  isSecureContext: true,
  crossOriginIsolated: true,
  SharedArrayBuffer: function SharedArrayBuffer() {},
});

const cap: Capability = {
  streaming: true,
  interim: true,
  diarization: 'none',
  wordTimestamps: false,
  trackInput: false,
  maxConcurrentSessions: 1,
  auth: ['none'],
  backend: 'never',
  platforms: ['web'],
  offline: false,
  languages: 'dynamic',
};

const engine = (id: string, capabilities: SttEngine['capabilities']): SttEngine => ({
  id,
  label: id.toUpperCase(),
  capabilities,
  configSchema: { type: 'object', properties: { fast: { type: 'boolean', default: true } } },
  open: async () => {
    throw new Error('not used');
  },
});

describe('audioTransportMode', () => {
  test('shared only when isolated and SAB exists', () => {
    expect(audioTransportMode({ crossOriginIsolated: true, sharedArrayBuffer: true })).toBe('shared');
    expect(audioTransportMode({ crossOriginIsolated: false, sharedArrayBuffer: true })).toBe('postMessage');
    expect(audioTransportMode({ crossOriginIsolated: true, sharedArrayBuffer: false })).toBe('postMessage');
  });
});

describe('engineRow', () => {
  test('passes the resolved config (defaults + stored) to capabilities()', () => {
    let seen: Record<string, unknown> | undefined;
    const row = engineRow(
      engine('a', (_env, config) => ((seen = config), cap)),
      env,
      { bogus: 1 },
    );
    expect(row.capability).toEqual(cap);
    expect(seen).toEqual({ fast: true });
  });
  test('a throwing engine yields an error row instead of throwing', () => {
    const row = engineRow(
      engine('b', () => {
        throw new Error('boom');
      }),
      env,
    );
    expect(row.capability).toBeNull();
    expect(row.error).toBe('boom');
  });
});

describe('buildReport', () => {
  const settings = { ...defaultSettings(), userTerms: ['Secret Name'], audio: { ...defaultSettings().audio, deviceId: 'abc123' } };
  const report = buildReport({
    now: new Date('2026-12-26T10:00:00Z'),
    userAgent: 'UA',
    language: 'de-DE',
    isolation: { state: 'isolated', crossOriginIsolated: true, sharedArrayBuffer: true, swControlled: true, swVersion: 'v1' },
    env,
    engines: [engine('a', () => cap)],
    settings,
    storage: { supported: true, usage: 5, quota: 10, persisted: false },
    cachedModels: [{ id: 'silero', version: '1', bytes: 3 }],
  });

  test('summarises isolation, engines, storage and models', () => {
    expect(report.generatedAt).toBe('2026-12-26T10:00:00.000Z');
    expect(report.isolation.audioTransport).toBe('shared');
    expect(report.engines.map((e) => e.id)).toEqual(['a']);
    expect(report.storage).toEqual({ usage: 5, quota: 10, persisted: false });
    expect(report.cachedModels).toHaveLength(1);
  });
  test('contains no vocabulary, device ids or credentials', () => {
    const json = JSON.stringify(report);
    expect(json).not.toContain('Secret Name');
    expect(json).not.toContain('abc123');
    expect(report.settings.audio.customDevice).toBe(true);
    expect('engineConfigs' in report.settings).toBe(false);
  });
  test('unsupported storage is null; the report is JSON-serialisable', () => {
    const r = buildReport({
      now: new Date(0),
      userAgent: '',
      language: '',
      isolation: { state: 'insecure-context', crossOriginIsolated: false, sharedArrayBuffer: false, swControlled: false },
      env,
      engines: [],
      settings: defaultSettings(),
      storage: { supported: false, usage: 0, quota: 0, persisted: undefined },
      cachedModels: null,
    });
    expect(r.storage).toBeNull();
    expect(JSON.parse(JSON.stringify(r)).cachedModels).toBeNull();
  });
});

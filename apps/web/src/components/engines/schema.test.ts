import { describe, expect, test } from 'bun:test';
import type { JSONSchema } from '@dc/engines';
import {
  coerceFieldValue,
  defaultConfig,
  humanizeKey,
  resolveConfig,
  sanitizeConfig,
  schemaToFields,
  withConfigValue,
} from './schema';

const schema: JSONSchema = {
  type: 'object',
  properties: {
    processLocally: { type: 'boolean', titleKey: 'engines:webspeech.config.processLocally', default: false },
    model: { type: 'string', title: 'Model', enum: ['fast', 'accurate'], default: 'fast' },
    region: { type: 'string', description: 'Azure region' },
    temperature: { type: 'number', minimum: 0, maximum: 1, default: 0.2 },
    maxAlternatives: { type: 'integer', minimum: 1, maximum: 5, default: 1 },
    quality: { type: 'integer', enum: [8, 16], default: 16 },
    apiKey: { type: 'string', secret: true },
  },
  required: ['region'],
};

describe('humanizeKey', () => {
  test('camelCase, snake and kebab', () => {
    expect(humanizeKey('maxAlternatives')).toBe('Max alternatives');
    expect(humanizeKey('api_key')).toBe('Api key');
    expect(humanizeKey('use-track-input')).toBe('Use track input');
  });
});

describe('schemaToFields', () => {
  const fields = schemaToFields(schema);
  const byKey = (k: string) => fields.find((f) => f.key === k)!;

  test('keeps property order and maps kinds', () => {
    expect(fields.map((f) => [f.key, f.kind])).toEqual([
      ['processLocally', 'boolean'],
      ['model', 'select'],
      ['region', 'text'],
      ['temperature', 'number'],
      ['maxAlternatives', 'number'],
      ['quality', 'select'],
      ['apiKey', 'secret'],
    ]);
  });
  test('labels: title, key fallback, i18n key', () => {
    expect(byKey('model').label).toBe('Model');
    expect(byKey('region').label).toBe('Region');
    expect(byKey('processLocally').labelKey).toBe('engines:webspeech.config.processLocally');
  });
  test('required, numeric bounds, integer flag', () => {
    expect(byKey('region').required).toBe(true);
    const t = byKey('temperature');
    expect(t.kind === 'number' && [t.min, t.max, t.integer]).toEqual([0, 1, false]);
    const m = byKey('maxAlternatives');
    expect(m.kind === 'number' && m.integer).toBe(true);
  });
  test('numeric enums become number selects', () => {
    const q = byKey('quality');
    expect(q.kind === 'select' && [q.valueType, q.options, q.default]).toEqual(['number', ['8', '16'], '16']);
  });
});

describe('coerceFieldValue', () => {
  const f = (k: string) => schemaToFields(schema).find((x) => x.key === k)!;
  test('clamps and rounds numbers', () => {
    expect(coerceFieldValue(f('temperature'), 5)).toBe(1);
    expect(coerceFieldValue(f('maxAlternatives'), 2.6)).toBe(3);
    expect(coerceFieldValue(f('maxAlternatives'), '9')).toBe(5);
  });
  test('rejects wrong types', () => {
    expect(coerceFieldValue(f('temperature'), 'abc')).toBeUndefined();
    expect(coerceFieldValue(f('temperature'), Number.NaN)).toBeUndefined();
    expect(coerceFieldValue(f('processLocally'), 'true')).toBeUndefined();
    expect(coerceFieldValue(f('region'), 4)).toBeUndefined();
  });
  test('select only accepts listed options and maps numeric values', () => {
    expect(coerceFieldValue(f('model'), 'accurate')).toBe('accurate');
    expect(coerceFieldValue(f('model'), 'other')).toBeUndefined();
    expect(coerceFieldValue(f('quality'), '8')).toBe(8);
    expect(coerceFieldValue(f('quality'), 8)).toBe(8);
  });
  test('secrets are never storable', () => {
    expect(coerceFieldValue(f('apiKey'), 'sk-123')).toBeUndefined();
  });
});

describe('sanitizeConfig / resolveConfig', () => {
  test('drops unknown keys, secrets and invalid values', () => {
    const out = sanitizeConfig(schema, {
      processLocally: true,
      model: 'nope',
      apiKey: 'sk-123',
      evil: 1,
      temperature: 7,
    });
    expect(out).toEqual({ processLocally: true, temperature: 1 });
  });
  test('non-objects give an empty config', () => {
    expect(sanitizeConfig(schema, null)).toEqual({});
    expect(sanitizeConfig(schema, [1, 2])).toEqual({});
    expect(sanitizeConfig(schema, 'x')).toEqual({});
  });
  test('defaults exclude secrets and keyless properties', () => {
    expect(defaultConfig(schema)).toEqual({ processLocally: false, model: 'fast', temperature: 0.2, maxAlternatives: 1, quality: 16 });
  });
  test('resolve overlays stored values on defaults', () => {
    const out = resolveConfig(schema, { model: 'accurate', apiKey: 'x' });
    expect(out.model).toBe('accurate');
    expect(out.processLocally).toBe(false);
    expect('apiKey' in out).toBe(false);
  });
});

describe('withConfigValue', () => {
  test('stores changed values, removes defaults / cleared / invalid ones', () => {
    let cfg = withConfigValue(schema, {}, 'processLocally', true);
    expect(cfg).toEqual({ processLocally: true });
    cfg = withConfigValue(schema, cfg, 'region', 'westeurope');
    expect(cfg).toEqual({ processLocally: true, region: 'westeurope' });
    cfg = withConfigValue(schema, cfg, 'processLocally', false);
    expect(cfg).toEqual({ region: 'westeurope' });
    cfg = withConfigValue(schema, cfg, 'region', '');
    expect(cfg).toEqual({});
    cfg = withConfigValue(schema, cfg, 'temperature', 'abc');
    expect(cfg).toEqual({});
  });
  test('ignores unknown keys and secrets', () => {
    expect(withConfigValue(schema, { model: 'accurate' }, 'apiKey', 'sk')).toEqual({ model: 'accurate' });
    expect(withConfigValue(schema, {}, 'nope', 1)).toEqual({});
  });
});

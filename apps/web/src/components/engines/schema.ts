import type { JSONSchema } from '@dc/engines';

type Prop = JSONSchema['properties'][string];

type FieldBase = {
  key: string;
  /** plain fallback label (schema `title` or a humanised key) */
  label: string;
  /** namespace-qualified i18n key (`engines:webspeech.config.x`) */
  labelKey?: string;
  description?: string;
  descriptionKey?: string;
  required: boolean;
};

export type SchemaField = FieldBase &
  (
    | { kind: 'text'; default?: string }
    | { kind: 'number'; integer: boolean; min?: number; max?: number; default?: number }
    | { kind: 'boolean'; default?: boolean }
    | { kind: 'select'; valueType: 'string' | 'number'; options: string[]; default?: string }
    | { kind: 'secret' }
  );

export type ConfigValue = string | number | boolean;
export type EngineConfig = Record<string, unknown>;

/** `maxAlternatives` → `Max alternatives` (only a last-resort label; real labels come from i18n / `title`). */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced === '' ? key : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function toField(key: string, prop: Prop, required: boolean): SchemaField {
  const base: FieldBase = { key, label: prop.title ?? humanizeKey(key), required };
  if (prop.titleKey) base.labelKey = prop.titleKey;
  if (prop.description !== undefined) base.description = prop.description;
  if (prop.descriptionKey) base.descriptionKey = prop.descriptionKey;

  if (prop.secret) return { ...base, kind: 'secret' };
  if (prop.enum && prop.enum.length > 0 && (prop.type === 'string' || prop.type === 'number' || prop.type === 'integer')) {
    const field: SchemaField = {
      ...base,
      kind: 'select',
      valueType: prop.type === 'string' ? 'string' : 'number',
      options: prop.enum.map(String),
    };
    if (prop.default !== undefined && field.options.includes(String(prop.default))) field.default = String(prop.default);
    return field;
  }
  switch (prop.type) {
    case 'boolean':
      return { ...base, kind: 'boolean', ...(typeof prop.default === 'boolean' ? { default: prop.default } : {}) };
    case 'number':
    case 'integer': {
      const f: SchemaField = { ...base, kind: 'number', integer: prop.type === 'integer' };
      if (prop.minimum !== undefined) f.min = prop.minimum;
      if (prop.maximum !== undefined) f.max = prop.maximum;
      if (isFiniteNumber(prop.default)) f.default = prop.default;
      return f;
    }
    default:
      return { ...base, kind: 'text', ...(typeof prop.default === 'string' ? { default: prop.default } : {}) };
  }
}

/** Schema → ordered, UI-agnostic field descriptors (property order of the schema is kept). */
export function schemaToFields(schema: JSONSchema): SchemaField[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([key, prop]) => toField(key, prop, required.has(key)));
}

/** Coerces `raw` into a valid value for `field`, or `undefined` when it can't be (→ the key is dropped). */
export function coerceFieldValue(field: SchemaField, raw: unknown): ConfigValue | undefined {
  switch (field.kind) {
    case 'secret':
      return undefined;
    case 'boolean':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'text':
      return typeof raw === 'string' ? raw : undefined;
    case 'number': {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (!isFiniteNumber(n)) return undefined;
      let v = field.integer ? Math.round(n) : n;
      if (field.min !== undefined) v = Math.max(field.min, v);
      if (field.max !== undefined) v = Math.min(field.max, v);
      return v;
    }
    case 'select': {
      const s = typeof raw === 'number' ? String(raw) : raw;
      if (typeof s !== 'string' || !field.options.includes(s)) return undefined;
      return field.valueType === 'number' ? Number(s) : s;
    }
  }
}

/**
 * Keeps only entries that belong to the schema and hold a valid value. Secrets are never kept (they live in the
 * credential vault). Unknown keys, wrong types and `__proto__` are dropped; numbers are clamped.
 */
export function sanitizeConfig(schema: JSONSchema, raw: unknown): EngineConfig {
  const out: EngineConfig = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const source = raw as Record<string, unknown>;
  for (const field of schemaToFields(schema)) {
    if (!Object.prototype.hasOwnProperty.call(source, field.key)) continue;
    const v = coerceFieldValue(field, source[field.key]);
    if (v !== undefined) out[field.key] = v;
  }
  return out;
}

/** The default as a stored value (numeric enums keep their number type). */
export function fieldDefault(field: SchemaField): ConfigValue | undefined {
  return field.kind === 'secret' || field.default === undefined ? undefined : coerceFieldValue(field, field.default);
}

/** Schema defaults for every non-secret property that declares one. */
export function defaultConfig(schema: JSONSchema): EngineConfig {
  const out: EngineConfig = {};
  for (const f of schemaToFields(schema)) {
    const d = fieldDefault(f);
    if (d !== undefined) out[f.key] = d;
  }
  return out;
}

/** Effective config: schema defaults overlaid with the sanitised stored values. */
export function resolveConfig(schema: JSONSchema, stored: unknown): EngineConfig {
  return { ...defaultConfig(schema), ...sanitizeConfig(schema, stored) };
}

/**
 * New stored config after the user edited `key`. `undefined` (cleared input) or an invalid value removes the key so
 * the default applies again. Values equal to the default are removed too, keeping the stored object minimal.
 */
export function withConfigValue(schema: JSONSchema, stored: unknown, key: string, raw: unknown): EngineConfig {
  const next = sanitizeConfig(schema, stored);
  const field = schemaToFields(schema).find((f) => f.key === key);
  if (!field || field.kind === 'secret') return next;
  const v = raw === undefined || raw === '' ? undefined : coerceFieldValue(field, raw);
  if (v === undefined || v === fieldDefault(field)) delete next[key];
  else next[key] = v;
  return next;
}

/** True when the schema has at least one field the form can show. */
export const hasConfigFields = (schema: JSONSchema): boolean => Object.keys(schema.properties).length > 0;

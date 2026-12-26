import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', 'locales');
const load = (lang: string, ns: string) => JSON.parse(readFileSync(join(root, lang, `${ns}.json`), 'utf8')) as Record<string, unknown>;
const namespaces = (lang: string) => readdirSync(join(root, lang)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = String(v);
  }
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)].map((m) => m[1]!).sort();
/** i18next plural suffixes differ per language (de/en: one+other) — compare keys with the suffix stripped. */
const base = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, '');

describe('locale catalogs (de must mirror en)', () => {
  test('same namespace files', () => {
    expect(namespaces('de')).toEqual(namespaces('en'));
  });

  for (const ns of namespaces('en')) {
    test(`namespace "${ns}": identical key set and placeholders`, () => {
      const en = flatten(load('en', ns));
      const de = flatten(load('de', ns));
      expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) {
        expect(`${k}: ${placeholders(de[k]!).join(',')}`).toBe(`${k}: ${placeholders(en[k]!).join(',')}`);
        expect(de[k]!.trim().length, `${ns}:${k} is empty in de`).toBeGreaterThan(0);
        expect(en[k]!.trim().length, `${ns}:${k} is empty in en`).toBeGreaterThan(0);
      }
      expect(new Set(Object.keys(en).map(base)).size).toBeGreaterThan(0);
    });
  }
});

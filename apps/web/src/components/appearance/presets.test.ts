import { describe, expect, test } from 'bun:test';
import type { Preset } from '@dc/core';
import { defaultAppearance } from '@dc/store';
import { appearanceEquals, exportEntries, referencedAssetIds, uniquePresetName, validatePresetName } from './presets';

const preset = (id: string, name: string, patch: Partial<typeof defaultAppearance> = {}): Preset => ({
  id,
  name,
  appearance: { ...defaultAppearance, ...patch },
});

describe('appearanceEquals', () => {
  test('equal and different', () => {
    expect(appearanceEquals(defaultAppearance, { ...defaultAppearance })).toBe(true);
    expect(appearanceEquals(defaultAppearance, { ...defaultAppearance, fontSize: 30 })).toBe(false);
  });
  test('compares after sanitising (out-of-range values clamp to the same thing)', () => {
    expect(appearanceEquals({ ...defaultAppearance, fontSize: 500 }, { ...defaultAppearance, fontSize: 120 })).toBe(true);
  });
});

describe('validatePresetName', () => {
  const existing = [preset('a', 'Lecture'), preset('b', 'Dinner')];
  test('valid', () => expect(validatePresetName('Quiet room', existing)).toBeNull());
  test('empty / whitespace', () => expect(validatePresetName('   ', existing)).toBe('empty'));
  test('too long', () => expect(validatePresetName('x'.repeat(61), existing)).toBe('too-long'));
  test('duplicates are case-insensitive, except the preset being renamed', () => {
    expect(validatePresetName(' lecture ', existing)).toBe('duplicate');
    expect(validatePresetName('lecture', existing, 'a')).toBeNull();
  });
});

describe('uniquePresetName', () => {
  test('keeps free names and numbers taken ones', () => {
    expect(uniquePresetName('Mine', ['Other'])).toBe('Mine');
    expect(uniquePresetName('Mine', ['mine'])).toBe('Mine (2)');
    expect(uniquePresetName('Mine', ['Mine', 'Mine (2)'])).toBe('Mine (3)');
  });
  test('trims, caps the length and has a fallback name', () => {
    expect(uniquePresetName('  ', [])).toBe('Preset');
    expect(uniquePresetName('x'.repeat(100), []).length).toBe(60);
    expect(uniquePresetName('x'.repeat(60), ['x'.repeat(60)]).length).toBeLessThanOrEqual(60);
  });
});

describe('exportEntries', () => {
  const input = { userPresets: [preset('a', 'A'), preset('b', 'B')], currentName: 'Now', current: defaultAppearance };
  test('all', () => expect(exportEntries('all', input).map((e) => e.name)).toEqual(['A', 'B']));
  test('current', () => {
    const out = exportEntries('current', input);
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('Now');
  });
});

describe('referencedAssetIds', () => {
  test('collects font and image ids', () => {
    const ids = referencedAssetIds([
      preset('a', 'A', { customFontAssetId: 'f1' }),
      preset('b', 'B', { backgroundImageAssetId: 'i1' }),
      preset('c', 'C'),
    ]);
    expect([...ids].sort()).toEqual(['f1', 'i1']);
  });
});

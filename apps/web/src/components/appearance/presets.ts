import type { AppearanceSettings, Preset } from '@dc/core';
import { sanitizeAppearance, type PresetEntry } from '@dc/store';

export const MAX_PRESET_NAME = 60;

/** Equality of two appearances after sanitising both (so a hand-edited / older preset compares correctly). */
export function appearanceEquals(a: AppearanceSettings, b: AppearanceSettings): boolean {
  const x = sanitizeAppearance(a) as Record<string, unknown>;
  const y = sanitizeAppearance(b) as Record<string, unknown>;
  return Object.keys(x).every((k) => x[k] === y[k]);
}

export type PresetNameError = 'empty' | 'too-long' | 'duplicate';

/** Validates a user preset name against the existing user presets (case-insensitive; `ignoreId` = the preset being renamed). */
export function validatePresetName(
  name: string,
  existing: readonly Pick<Preset, 'id' | 'name'>[],
  ignoreId?: string,
): PresetNameError | null {
  const n = name.trim();
  if (n === '') return 'empty';
  if (n.length > MAX_PRESET_NAME) return 'too-long';
  const lower = n.toLocaleLowerCase();
  if (existing.some((p) => p.id !== ignoreId && p.name.trim().toLocaleLowerCase() === lower)) return 'duplicate';
  return null;
}

/** `Name`, `Name (2)`, `Name (3)` … — the first variant not yet taken (case-insensitive), capped at the name limit. */
export function uniquePresetName(name: string, taken: readonly string[]): string {
  const base = name.trim().slice(0, MAX_PRESET_NAME) || 'Preset';
  const used = new Set(taken.map((n) => n.trim().toLocaleLowerCase()));
  if (!used.has(base.toLocaleLowerCase())) return base;
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, MAX_PRESET_NAME - suffix.length)}${suffix}`;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

/** Entries for "Export all my presets" / "Export current settings". */
export function exportEntries(
  scope: 'all' | 'current',
  input: { userPresets: readonly Preset[]; currentName: string; current: AppearanceSettings },
): PresetEntry[] {
  if (scope === 'all') return input.userPresets.map((p) => ({ name: p.name, appearance: p.appearance }));
  return [{ name: input.currentName, appearance: input.current }];
}

/** Asset ids (custom font / background image) used by any of the presets. */
export function referencedAssetIds(presets: readonly Pick<Preset, 'appearance'>[]): Set<string> {
  const ids = new Set<string>();
  for (const p of presets) {
    if (p.appearance.customFontAssetId) ids.add(p.appearance.customFontAssetId);
    if (p.appearance.backgroundImageAssetId) ids.add(p.appearance.backgroundImageAssetId);
  }
  return ids;
}

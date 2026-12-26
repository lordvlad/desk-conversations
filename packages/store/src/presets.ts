import type { AppearanceSettings, Preset } from '@dc/core';
import { newId } from '@dc/core';
import { sanitizeAppearance } from './appearance';
import { getDb } from './db';

/** User presets, sorted by name. Built-in presets are not stored (see `BUILTIN_PRESETS`). */
export async function listPresets(): Promise<Preset[]> {
  const rows = await getDb().presets.toArray();
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** Creates (no `id`) or overwrites a preset; the appearance is sanitised. Returns the stored preset. */
export async function savePreset(input: { id?: string; name: string; appearance: AppearanceSettings }): Promise<Preset> {
  const preset: Preset = {
    id: input.id ?? newId('preset-'),
    name: input.name.trim() || 'Preset',
    appearance: sanitizeAppearance(input.appearance),
  };
  await getDb().presets.put(preset);
  return preset;
}

export async function deletePreset(id: string): Promise<void> {
  await getDb().presets.delete(id);
}

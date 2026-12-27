import { useStore } from 'zustand';
import type { LocalEngineSettings, TierId } from '@dc/engines';
import { settingsStore } from '@dc/store';

/** Settings → `/settings/localModels` */
export const LOCAL_MODELS_SECTION = 'localModels';

/** Free-form settings (`settingsStore` extras) in the `localModels.*` namespace. */
export const KEY_TIER = 'localModels.tier';
export const KEY_WORD_TIMESTAMPS = 'localModels.wordTimestamps';

export type TierSetting = TierId | 'auto';
const TIER_VALUES: readonly TierSetting[] = ['auto', 'lite', 'balanced', 'max'];

export const isTierSetting = (v: unknown): v is TierSetting => TIER_VALUES.includes(v as TierSetting);

/** What the engine reads at the start of every session. */
export function localEngineSettings(): LocalEngineSettings {
  const s = settingsStore.getState();
  const tier = s.getExtra<unknown>(KEY_TIER, 'auto');
  return { tier: isTierSetting(tier) ? tier : 'auto', wordTimestamps: s.getExtra<unknown>(KEY_WORD_TIMESTAMPS, true) !== false };
}

export function useLocalEngineSettings(): LocalEngineSettings {
  // the extras object is replaced on every change, so selecting it re-renders exactly then
  useStore(settingsStore, (s) => s.extras);
  return localEngineSettings();
}

export function saveLocalEngineSettings(patch: Partial<LocalEngineSettings>): void {
  const s = settingsStore.getState();
  if (patch.tier !== undefined) s.setExtra(KEY_TIER, patch.tier);
  if (patch.wordTimestamps !== undefined) s.setExtra(KEY_WORD_TIMESTAMPS, patch.wordTimestamps);
}

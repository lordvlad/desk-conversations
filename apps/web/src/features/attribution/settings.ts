import { useMemo } from 'react';
import { DEFAULT_THRESHOLDS, type CertaintyThresholds } from '@dc/analysis';
import { settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';
import { ATTRIBUTION_SETTINGS } from '../speakers/api';
import { ATTRIBUTION_DEBUG_PANEL_KEY, EMBEDDER_CHOICES, type EmbedderChoice } from './constants';
import { sanitizeThresholds } from './thresholds';

type Extras = Record<string, unknown>;

const cache = new WeakMap<object, CertaintyThresholds>();

/** Thresholds from a settings `extras` bag; identity-stable per stored object so bubbles can call it while rendering. */
export function thresholdsFromExtras(extras: Extras): CertaintyThresholds {
  const raw = extras[ATTRIBUTION_SETTINGS.thresholds];
  if (typeof raw !== 'object' || raw === null) return DEFAULT_THRESHOLDS;
  let hit = cache.get(raw);
  if (!hit) {
    hit = sanitizeThresholds(raw);
    cache.set(raw, hit);
  }
  return hit;
}

export const getThresholds = (): CertaintyThresholds => thresholdsFromExtras(settingsStore.getState().extras);
export const isOverlayOn = (): boolean => settingsStore.getState().extras[ATTRIBUTION_SETTINGS.overlay] === true;
export const isDebugPanelOn = (): boolean => settingsStore.getState().extras[ATTRIBUTION_DEBUG_PANEL_KEY] === true;

export const readEnabled = (extras: Extras): boolean => extras[ATTRIBUTION_SETTINGS.enabled] !== false;
export const readEmbedder = (extras: Extras): EmbedderChoice => {
  const v = extras[ATTRIBUTION_SETTINGS.embedder];
  return (EMBEDDER_CHOICES as readonly unknown[]).includes(v) ? (v as EmbedderChoice) : 'auto';
};

export const useThresholds = (): CertaintyThresholds => {
  const raw = useSettings((s) => s.extras[ATTRIBUTION_SETTINGS.thresholds]);
  return useMemo(() => thresholdsFromExtras({ [ATTRIBUTION_SETTINGS.thresholds]: raw }), [raw]);
};
export const useOverlayOn = (): boolean => useSettings((s) => s.extras[ATTRIBUTION_SETTINGS.overlay] === true);
export const useDebugPanelOn = (): boolean => useSettings((s) => s.extras[ATTRIBUTION_DEBUG_PANEL_KEY] === true);
export const useEnabled = (): boolean => useSettings((s) => readEnabled(s.extras));
export const useEmbedder = (): EmbedderChoice => useSettings((s) => readEmbedder(s.extras));

import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { EnginePricing } from '@dc/engines';
import { sessionStatusStore } from '../session/status';

export type EngineCost = {
  perMinuteUsd: number;
  /** audio sources billed in parallel (every source has its own engine session) */
  sources: number;
  totalPerMinuteUsd: number;
  totalPerHourUsd: number;
  noteKey?: string;
};

/** `sources × price`: guests and tab audio each open their own provider session (DESIGN §5.7 "Engine fan-out"). */
export function engineCost(pricing: EnginePricing | undefined, sources: number): EngineCost | undefined {
  if (!pricing || !Number.isFinite(pricing.perMinuteUsd) || pricing.perMinuteUsd <= 0) return undefined;
  const n = Math.max(1, Math.floor(sources));
  const total = pricing.perMinuteUsd * n;
  return {
    perMinuteUsd: pricing.perMinuteUsd,
    sources: n,
    totalPerMinuteUsd: total,
    totalPerHourUsd: total * 60,
    ...(pricing.noteKey ? { noteKey: pricing.noteKey } : {}),
  };
}

/** `$0.0077`, `$0.031`, `$1.63`: enough digits to keep two significant figures below one dollar. */
export function formatUsd(value: number, locale: string): string {
  const digits = value >= 1 ? 2 : value >= 0.1 ? 3 : 4;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: value >= 1 ? 2 : Math.min(3, digits),
    maximumFractionDigits: digits,
  }).format(value);
}

/**
 * Sources the user *plans* to run in parallel (e.g. the guest feature sets the number of invited guests + the host
 * mic). The cost line shows `max(live sources, planned)`.
 */
export const plannedSourcesStore = createStore<{ planned: number }>(() => ({ planned: 1 }));

/** Guests/tab-audio features call this when the expected number of parallel audio sources changes. */
export function setPlannedSources(n: number): void {
  plannedSourcesStore.setState({ planned: Math.max(1, Math.floor(n)) });
}

/** Audio sources the next/current session bills: the larger of live and planned sources, at least 1. */
export function useEngineSourceCount(): number {
  const planned = useStore(plannedSourcesStore, (s) => s.planned);
  const live = useStore(sessionStatusStore, (s) => Object.values(s.sources).filter((x) => x.state !== 'closed').length);
  return Math.max(1, planned, live);
}

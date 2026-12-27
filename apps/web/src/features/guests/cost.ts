import type { SttEngine } from '@dc/engines';

/** Structural view of `SttEngine.pricing` (added by the cloud-engines slice); engines without it have no price. */
type PricedEngine = SttEngine & {
  pricing?(config?: Record<string, unknown>): { perMinuteUsd: number } | undefined;
};

export type CostLine = { priced: true; price: string; total: string } | { priced: false };

/** "4 sources × $0.0077/min" (DESIGN §5.7): the per-source list price times the number of parallel engine sessions. */
export function engineCostLine(engine: SttEngine, config: Record<string, unknown> | undefined, sources: number, locale: string): CostLine | undefined {
  const p = (engine as PricedEngine).pricing?.(config);
  if (!p) return sources > 1 ? { priced: false } : undefined;
  if (p.perMinuteUsd <= 0) return undefined;
  const digits = p.perMinuteUsd < 0.1 ? 4 : 2;
  const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: digits });
  return { priced: true, price: fmt.format(p.perMinuteUsd), total: fmt.format(p.perMinuteUsd * sources) };
}

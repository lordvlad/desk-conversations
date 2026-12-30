import type { SttEngine } from '@dc/engines';
import { effectiveRate } from '../../session/billing';

export type CostLine = { priced: true; price: string; total: string } | { priced: false };

/** "4 sources × $0.0077/min" (DESIGN §5.7): the per-source estimated price (list price or the user's rate) times the number of parallel engine sessions. */
export function engineCostLine(engine: SttEngine, config: Record<string, unknown> | undefined, sources: number, locale: string): CostLine | undefined {
  const p = effectiveRate(engine.id, config).perMinuteUsd;
  if (p === undefined) return sources > 1 ? { priced: false } : undefined;
  if (p <= 0) return undefined;
  const digits = p < 0.1 ? 4 : 2;
  const fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: digits });
  return { priced: true, price: fmt.format(p), total: fmt.format(p * sources) };
}

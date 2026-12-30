import { isPaidEngine, lookupPrice, type EnginePricing } from '@dc/engines';
import { settingsStore } from '@dc/store';

/**
 * Meters billed audio duration: one running interval per engine session (every parallel source, guests included, is
 * its own provider session). An interval is open while the provider connection is live; pause, reconnect gaps and
 * closing end it, and each interval keeps the rate it was opened with, so a model change between intervals is priced
 * correctly. The result is an estimate: free tiers, discounts and the provider's own rounding are ignored.
 */
export class BillingMeter {
  private running = new Map<string, { since: number; rate: number | undefined }>();
  private doneMs = 0;
  private doneUsd = 0;
  private unpricedMs = 0;

  constructor(private now: () => number = Date.now) {}

  /** Starts billing `key` at `perMinuteUsd` (`undefined` = unknown rate). Restarting with a different rate splits the interval. */
  start(key: string, perMinuteUsd: number | undefined): void {
    const cur = this.running.get(key);
    if (cur) {
      if (cur.rate === perMinuteUsd) return;
      this.stop(key);
    }
    this.running.set(key, { since: this.now(), rate: perMinuteUsd });
  }

  stop(key: string): void {
    const cur = this.running.get(key);
    if (!cur) return;
    this.running.delete(key);
    this.settle(this.now() - cur.since, cur.rate);
  }

  stopAll(): void {
    for (const key of [...this.running.keys()]) this.stop(key);
  }

  isRunning(key: string): boolean {
    return this.running.has(key);
  }

  /** `costUsd` covers the intervals with a known rate; `unpricedSeconds` were billed without one (no complete estimate). */
  snapshot(): { seconds: number; costUsd: number; unpricedSeconds: number; running: number } {
    let ms = this.doneMs;
    let usd = this.doneUsd;
    let unpriced = this.unpricedMs;
    const t = this.now();
    for (const { since, rate } of this.running.values()) {
      const d = Math.max(0, t - since);
      ms += d;
      if (rate === undefined) unpriced += d;
      else usd += (d / 60_000) * rate;
    }
    return { seconds: ms / 1000, costUsd: usd, unpricedSeconds: unpriced / 1000, running: this.running.size };
  }

  private settle(ms: number, rate: number | undefined): void {
    const d = Math.max(0, ms);
    this.doneMs += d;
    if (rate === undefined) this.unpricedMs += d;
    else this.doneUsd += (d / 60_000) * rate;
  }
}

// ───────────────────────── rates ─────────────────────────

const RATES_KEY = 'billing.rates';
const LEDGER_KEY = 'billing.ledger';

export type EffectiveRate = {
  /** USD per audio minute and source; `undefined` = no published price and no user rate */
  perMinuteUsd: number | undefined;
  override: boolean;
  quote: EnginePricing | undefined;
};

export function getRateOverrides(): Record<string, number> {
  const raw = settingsStore.getState().getExtra<unknown>(RATES_KEY, {});
  const out: Record<string, number> = {};
  if (typeof raw === 'object' && raw !== null) {
    for (const [id, v] of Object.entries(raw)) if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[id] = v;
  }
  return out;
}

/** `undefined` or a non-finite/negative value removes the override. */
export function setRateOverride(engineId: string, perMinuteUsd: number | undefined): void {
  const next = { ...getRateOverrides() };
  if (perMinuteUsd === undefined || !Number.isFinite(perMinuteUsd) || perMinuteUsd < 0) delete next[engineId];
  else next[engineId] = perMinuteUsd;
  settingsStore.getState().setExtra(RATES_KEY, next);
}

/** The rate an engine session is billed at in estimates: the user's rate if set, else the price table (the engine's config decides the model). */
export function effectiveRate(engineId: string, config?: Record<string, unknown>, overrides: Record<string, number> = getRateOverrides()): EffectiveRate {
  const quote = lookupPrice(engineId, config);
  const o = overrides[engineId];
  return o !== undefined ? { perMinuteUsd: o, override: true, quote } : { perMinuteUsd: quote?.perMinuteUsd, override: false, quote };
}

export { isPaidEngine };

// ───────────────────────── monthly ledger ─────────────────────────

export type LedgerMonth = { seconds: number; costUsd: number; /** seconds billed without a known rate (cost excludes them) */ unpricedSeconds: number };
export type Ledger = Record<string, Record<string, LedgerMonth>>;

const MAX_MONTHS = 24;

/** Local calendar month key `YYYY-MM`. */
export function monthKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function getLedger(): Ledger {
  const raw = settingsStore.getState().getExtra<unknown>(LEDGER_KEY, {});
  const out: Ledger = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [month, engines] of Object.entries(raw)) {
    if (typeof engines !== 'object' || engines === null) continue;
    const row: Record<string, LedgerMonth> = {};
    for (const [id, v] of Object.entries(engines)) {
      const m = v as Partial<LedgerMonth> | null;
      if (m && Number.isFinite(m.seconds) && Number.isFinite(m.costUsd)) {
        row[id] = { seconds: m.seconds!, costUsd: m.costUsd!, unpricedSeconds: Number.isFinite(m.unpricedSeconds) ? m.unpricedSeconds! : 0 };
      }
    }
    out[month] = row;
  }
  return out;
}

export function addToLedger(engineId: string, at: number, usage: { seconds: number; costUsd: number; unpricedSeconds: number }): void {
  if (usage.seconds <= 0) return;
  const ledger = getLedger();
  const month = monthKey(at);
  const row = (ledger[month] ??= {});
  const cur = row[engineId] ?? { seconds: 0, costUsd: 0, unpricedSeconds: 0 };
  row[engineId] = {
    seconds: cur.seconds + usage.seconds,
    costUsd: cur.costUsd + usage.costUsd,
    unpricedSeconds: cur.unpricedSeconds + usage.unpricedSeconds,
  };
  for (const old of Object.keys(ledger).sort().slice(0, -MAX_MONTHS)) delete ledger[old];
  settingsStore.getState().setExtra(LEDGER_KEY, ledger);
}

export function clearLedger(): void {
  settingsStore.getState().setExtra(LEDGER_KEY, undefined);
}

/** Sum over engines of one month. */
export function monthTotal(ledger: Ledger, month: string): LedgerMonth {
  const t: LedgerMonth = { seconds: 0, costUsd: 0, unpricedSeconds: 0 };
  for (const m of Object.values(ledger[month] ?? {})) {
    t.seconds += m.seconds;
    t.costUsd += m.costUsd;
    t.unpricedSeconds += m.unpricedSeconds;
  }
  return t;
}

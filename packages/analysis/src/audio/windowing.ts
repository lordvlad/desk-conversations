/** Embedding window geometry (audio ms). */
export type WindowConfig = {
  /** nominal window length */
  windowMs: number;
  /** distance between window starts inside a region */
  hopMs: number;
  /** a closing region emits a tail window when at least this much of it is not covered by earlier windows */
  minTailMs: number;
  /** regions (and windows) shorter than this are never embedded */
  minWindowMs: number;
};

/**
 * Regions down to 0.3 s still get a (short, down-weighted, tempered) window so that one-word answers ("Okay.", "Really?")
 * carry *some* acoustic evidence of their own instead of falling back to the previous speaker (P3 eval set).
 */
export const DEFAULT_WINDOW_CONFIG: WindowConfig = { windowMs: 1500, hopMs: 750, minTailMs: 300, minWindowMs: 300 };

/** A window that should be embedded (audio ms). `short` = shorter than nominal or a tail window. */
export type WindowSpec = { regionId: number; t0: number; t1: number; short: boolean };

type RegionView = { id: number; t0: number; t1: number };

/**
 * Cuts a speech region into embedding windows as the region grows (one region at a time, regions arrive in order):
 *  - full windows `[t0 + k·hop, +window]` are emitted as soon as the region extends to their end;
 *  - on close, if ≥ `minTailMs` of the region is not covered by an emitted window, one tail window is emitted: the
 *    last `window` ms of the region (the whole region when it is shorter), marked `short`;
 *  - regions shorter than `minWindowMs` produce nothing.
 */
export class WindowScheduler {
  private readonly cfg: WindowConfig;
  private regionId = -1;
  private next = 0;
  private covered = 0;

  constructor(cfg: Partial<WindowConfig> = {}) {
    this.cfg = { ...DEFAULT_WINDOW_CONFIG, ...cfg };
  }

  /** the region exists / has grown to `region.t1`: returns the full windows that became complete */
  update(region: RegionView): WindowSpec[] {
    this.track(region);
    const { windowMs, hopMs } = this.cfg;
    const out: WindowSpec[] = [];
    while (region.t1 >= this.next + windowMs) {
      out.push({ regionId: region.id, t0: this.next, t1: this.next + windowMs, short: false });
      this.covered = this.next + windowMs;
      this.next += hopMs;
    }
    return out;
  }

  /** the region ended at `region.t1`: returns the tail window (if any) and resets for the next region */
  close(region: RegionView): WindowSpec[] {
    this.track(region);
    const { windowMs, minTailMs, minWindowMs } = this.cfg;
    const length = region.t1 - region.t0;
    const out: WindowSpec[] = [];
    if (length >= minWindowMs && region.t1 - this.covered >= minTailMs) {
      out.push({ regionId: region.id, t0: Math.max(region.t0, region.t1 - windowMs), t1: region.t1, short: true });
    }
    this.regionId = -1;
    return out;
  }

  private track(region: RegionView): void {
    if (region.id === this.regionId) return;
    this.regionId = region.id;
    this.next = region.t0;
    this.covered = region.t0;
  }
}

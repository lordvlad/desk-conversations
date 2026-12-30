/**
 * Per-source loudness envelopes on one shared (capture-time) clock. Everything the cross-talk filter knows about
 * "who is loudest" and "do these two microphones hear the same utterance" comes from here.
 *
 * Times are epoch milliseconds of the moment the sound was captured (not when a frame reached the host), so a
 * guest that joined late, or whose audio is delayed by the network, still lines up with the host microphone.
 */

export const ENV_BIN_MS = 50;
/** levels below this (gated linear RMS) count as silence */
export const ENV_FLOOR = 0.004;

export type Acoustics = {
  /** Pearson correlation of the two envelopes at the best lag, 0..1 (0 when there is too little signal) */
  corr: number;
  /** `b` is heard `lagMs` later than `a` (network / buffering skew) */
  lagMs: number;
  /** bins where either source is voiced */
  voiced: number;
  /** share (0..1) of the voiced bins in which `a` is the louder of the two (after lag correction) */
  shareA: number;
  shareB: number;
  /** mean level of each source over the window */
  levelA: number;
  levelB: number;
};

/** correlation given up at the edge of the lag search range */
const LAG_PENALTY = 0.07;

const compress = (x: number): number => Math.log1p(x * 60);

export class EnvelopeBank {
  private bins = new Map<string, Map<number, number>>();
  private lags = new Map<string, number>();

  constructor(private keepMs = 40_000, private binMs = ENV_BIN_MS) {}

  /** `tMs` = capture time of the frame; `level` = VAD-gated RMS (0 for non-speech frames). */
  push(sourceId: string, tMs: number, level: number): void {
    let per = this.bins.get(sourceId);
    if (!per) this.bins.set(sourceId, (per = new Map()));
    const idx = Math.floor(tMs / this.binMs);
    const cur = per.get(idx);
    if (cur === undefined || level > cur) per.set(idx, level);
    if (per.size > (this.keepMs / this.binMs) * 1.5) this.prune(tMs);
  }

  sources(): string[] {
    return [...this.bins.keys()];
  }

  has(sourceId: string): boolean {
    return this.bins.has(sourceId);
  }

  removeSource(sourceId: string): void {
    this.bins.delete(sourceId);
    for (const k of [...this.lags.keys()]) if (k.split('|').includes(sourceId)) this.lags.delete(k);
  }

  prune(nowMs: number): void {
    const min = Math.floor((nowMs - this.keepMs) / this.binMs);
    for (const per of this.bins.values()) for (const k of per.keys()) if (k < min) per.delete(k);
  }

  level(sourceId: string, idx: number): number {
    return this.bins.get(sourceId)?.get(idx) ?? 0;
  }

  /** Learned skew of `b` relative to `a` (0 until a confident correlation peak was seen). */
  lag(a: string, b: string): number {
    return a < b ? (this.lags.get(`${a}|${b}`) ?? 0) : -(this.lags.get(`${b}|${a}`) ?? 0);
  }

  private setLag(a: string, b: string, lagMs: number): void {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const v = a < b ? lagMs : -lagMs;
    const cur = this.lags.get(key);
    this.lags.set(key, cur === undefined ? v : cur * 0.6 + v * 0.4);
  }

  /** Highest level of the source in `[fromMs, toMs]`. */
  peak(sourceId: string, fromMs: number, toMs: number): number {
    let m = 0;
    for (let i = Math.floor(fromMs / this.binMs); i <= Math.floor(toMs / this.binMs); i++) m = Math.max(m, this.level(sourceId, i));
    return m;
  }

  /** Does the source have any envelope data in the window? */
  known(sourceId: string, fromMs: number, toMs: number): boolean {
    const per = this.bins.get(sourceId);
    if (!per) return false;
    for (let i = Math.floor(fromMs / this.binMs); i <= Math.floor(toMs / this.binMs); i++) if (per.has(i)) return true;
    return false;
  }

  /**
   * Compares two sources over `[fromMs, toMs]` (times on the shared clock, `a`'s view). `maxLagMs` bounds the
   * skew search around the learned lag; a confident peak updates the learned lag.
   */
  compare(a: string, b: string, fromMs: number, toMs: number, maxLagMs = 600): Acoustics {
    const bm = this.binMs;
    const i0 = Math.floor(fromMs / bm);
    const i1 = Math.floor(toMs / bm);
    const n = Math.max(0, i1 - i0 + 1);
    const empty: Acoustics = { corr: 0, lagMs: this.lag(a, b), voiced: 0, shareA: 0, shareB: 0, levelA: 0, levelB: 0 };
    if (n === 0 || !this.bins.has(a) || !this.bins.has(b)) return empty;
    const xa = new Float64Array(n);
    let activeA = 0;
    for (let k = 0; k < n; k++) {
      const l = this.level(a, i0 + k);
      xa[k] = l >= ENV_FLOOR ? compress(l) : 0;
      if (xa[k]! > 0) activeA++;
    }
    const center = Math.round(this.lag(a, b) / bm);
    const span = Math.ceil(maxLagMs / bm);
    let best = { corr: -1, lag: center };
    const xb = new Float64Array(n);
    for (let lag = center - span; lag <= center + span; lag++) {
      let activeB = 0;
      for (let k = 0; k < n; k++) {
        const l = this.level(b, i0 + k + lag);
        xb[k] = l >= ENV_FLOOR ? compress(l) : 0;
        if (xb[k]! > 0) activeB++;
      }
      if (activeA < 3 || activeB < 3) continue;
      // searching many lags inflates the correlation of unrelated envelopes: lags far from the learned one pay a small price
      const c = pearson(xa, xb) - (LAG_PENALTY * Math.abs(lag - center)) / span;
      if (c > best.corr) best = { corr: c, lag };
    }
    const lagBins = best.corr < 0 ? center : best.lag;
    let voiced = 0;
    let ownA = 0;
    let ownB = 0;
    let sumA = 0;
    let sumB = 0;
    for (let k = 0; k < n; k++) {
      const la = this.level(a, i0 + k);
      const lb = this.level(b, i0 + k + lagBins);
      sumA += la;
      sumB += lb;
      if (la < ENV_FLOOR && lb < ENV_FLOOR) continue;
      voiced++;
      if (la > lb) ownA++;
      else if (lb > la) ownB++;
    }
    // the best of ~25 lags over a short window is high by chance: discount by the sampling noise (~1/sqrt(n))
    const corr = Math.max(0, best.corr - (voiced > 0 ? 0.7 / Math.sqrt(voiced) : 0));
    const lagMs = lagBins * bm;
    if (corr >= 0.6 && activeA >= 6) this.setLag(a, b, lagMs);
    return {
      corr,
      lagMs,
      voiced,
      shareA: voiced ? ownA / voiced : 0,
      shareB: voiced ? ownB / voiced : 0,
      levelA: sumA / n,
      levelB: sumB / n,
    };
  }
}

function pearson(x: Float64Array, y: Float64Array): number {
  const n = x.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) (mx += x[i]!), (my += y[i]!);
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - mx;
    const dy = y[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

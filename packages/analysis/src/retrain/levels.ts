import type { VoiceFrame } from '../speakers/contracts';

/** One per-second reading (clock ms). Either value may be absent (no speech / no non-speech frames in that second). */
export type LevelSample = { at: number; speechDb?: number; noiseDb?: number };

export type LevelKind = 'level' | 'noise';

/**
 * Result of the baseline-vs-recent comparison. `deltaDb` = recent − baseline of the more significant series (0 when
 * there was not enough data), `at` = clock ms of the estimated onset (only when `changed`).
 */
export type LevelChange = { changed: LevelKind | undefined; deltaDb: number; at: number | undefined };

export type LevelConfig = {
  /** the "recent" window that is compared against the baseline (ms) */
  recentMs: number;
  /** the baseline: this long, directly before the recent window (ms) */
  baselineMs: number;
  /** minimum per-second samples in the baseline (≈ 30 s of data) */
  minBaselineSamples: number;
  /** minimum per-second samples in the recent window */
  minRecentSamples: number;
  /** |Δ speech level| at or above this ⇒ `'level'` (dB) */
  levelDeltaDb: number;
  /** |Δ noise floor| at or above this ⇒ `'noise'` (dB) */
  noiseDeltaDb: number;
  /** percentile of non-speech frame rms (dBFS) that makes the per-second noise floor */
  noisePercentile: number;
  /** a second needs at least this many speech frames for a speech level (32 ms frames) */
  minSpeechFrames: number;
  /** a second needs at least this many non-speech frames for a noise floor */
  minNoiseFrames: number;
  /** onset estimation: each side of the split needs this many samples */
  minOnsetSideSamples: number;
};

export const DEFAULT_LEVEL_CONFIG: LevelConfig = {
  recentMs: 60_000,
  baselineMs: 300_000,
  minBaselineSamples: 30,
  minRecentSamples: 5,
  levelDeltaDb: 6,
  noiseDeltaDb: 8,
  noisePercentile: 0.1,
  minSpeechFrames: 3,
  minNoiseFrames: 5,
  minOnsetSideSamples: 5,
};

/** Floor for dBFS conversions (silence ⇒ −100 dBFS instead of −∞). */
export const MIN_RMS = 1e-5;

export const rmsToDb = (rms: number): number => 20 * Math.log10(Math.max(rms, MIN_RMS));

/** Linear-interpolated percentile (`p` in 0..1) of an ascending-sorted array; NaN for an empty one. */
export function percentileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

const median = (values: readonly number[]): number =>
  percentileSorted([...values].sort((x, y) => x - y), 0.5);

type Point = { at: number; v: number };

/**
 * Per-second speech level and noise floor of a source, and the change detector used by the retrain monitor's cause
 * check (§5.6): "did the input level or the noise floor change sharply when certainty dropped?".
 *
 * Feed it either per-second samples (`record`) or raw VAD frames (`feedFrame`); both are clock-ms based.
 */
export class LevelTracker {
  readonly config: LevelConfig;
  private level: Point[] = [];
  private noise: Point[] = [];
  private levelSorted = true;
  private noiseSorted = true;
  private latest = Number.NEGATIVE_INFINITY;
  // frame aggregation of the current second
  private bucket: number | undefined;
  private speechSum = 0;
  private speechN = 0;
  private noiseDbs: number[] = [];

  constructor(config: Partial<LevelConfig> = {}) {
    this.config = { ...DEFAULT_LEVEL_CONFIG, ...config };
  }

  /** a per-second reading */
  record(sample: LevelSample): void {
    if (!Number.isFinite(sample.at)) return;
    if (sample.speechDb !== undefined && Number.isFinite(sample.speechDb)) {
      this.push(this.level, { at: sample.at, v: sample.speechDb }, 'level');
    }
    if (sample.noiseDb !== undefined && Number.isFinite(sample.noiseDb)) {
      this.push(this.noise, { at: sample.at, v: sample.noiseDb }, 'noise');
    }
    if (sample.at > this.latest) {
      this.latest = sample.at;
      this.prune();
    }
  }

  /**
   * One VAD frame at wall-clock `clockMs`. Frames are aggregated per second: speech level = dBFS of the mean rms of
   * the speech frames, noise floor = 10th percentile of the non-speech frames' rms in dBFS. A second is emitted when
   * the first frame of a later second arrives (or on `flush`).
   */
  feedFrame(clockMs: number, frame: VoiceFrame): void {
    if (!Number.isFinite(clockMs)) return;
    const bucket = Math.floor(clockMs / 1000);
    if (this.bucket !== undefined && bucket > this.bucket) this.flush();
    this.bucket ??= bucket;
    if (frame.speech) {
      this.speechSum += frame.rms;
      this.speechN++;
    } else {
      this.noiseDbs.push(rmsToDb(frame.rms));
    }
  }

  /** emits the partially collected second (if any) */
  flush(): void {
    if (this.bucket === undefined) return;
    const c = this.config;
    const sample: LevelSample = { at: this.bucket * 1000 };
    if (this.speechN >= c.minSpeechFrames) sample.speechDb = rmsToDb(this.speechSum / this.speechN);
    if (this.noiseDbs.length >= c.minNoiseFrames) {
      sample.noiseDb = percentileSorted(
        [...this.noiseDbs].sort((a, b) => a - b),
        c.noisePercentile,
      );
    }
    this.bucket = undefined;
    this.speechSum = 0;
    this.speechN = 0;
    this.noiseDbs = [];
    this.record(sample);
  }

  /** number of retained per-second readings (speech level, noise floor) */
  size(): { level: number; noise: number } {
    return { level: this.level.length, noise: this.noise.length };
  }

  /**
   * Compares the last `recentMs` before `now` with the `baselineMs` before that. Needs `minBaselineSamples` baseline
   * and `minRecentSamples` recent readings per series. If both series exceed their thresholds, the one that exceeds
   * its threshold by the larger factor is reported. `at` is the onset of the step (max-contrast split of the whole
   * retained history), so callers can tell a fresh change from an old one.
   */
  compare(now: number): LevelChange {
    const c = this.config;
    const a = this.compareSeries(this.sorted('level'), now, c.levelDeltaDb);
    const b = this.compareSeries(this.sorted('noise'), now, c.noiseDeltaDb);
    const pick = (kind: LevelKind, r: SeriesResult): LevelChange => ({
      changed: r.exceeded ? kind : undefined,
      deltaDb: r.delta,
      at: r.exceeded ? r.onset : undefined,
    });
    const ca = pick('level', a);
    const cb = pick('noise', b);
    if (a.exceeded && b.exceeded) return a.ratio >= b.ratio ? ca : cb;
    if (a.exceeded) return ca;
    if (b.exceeded) return cb;
    return Math.abs(a.ratio) >= Math.abs(b.ratio) ? ca : cb;
  }

  reset(): void {
    this.level = [];
    this.noise = [];
    this.levelSorted = true;
    this.noiseSorted = true;
    this.latest = Number.NEGATIVE_INFINITY;
    this.bucket = undefined;
    this.speechSum = 0;
    this.speechN = 0;
    this.noiseDbs = [];
  }

  private push(series: Point[], p: Point, kind: LevelKind): void {
    const last = series[series.length - 1];
    if (last && p.at < last.at) {
      if (kind === 'level') this.levelSorted = false;
      else this.noiseSorted = false;
    }
    series.push(p);
  }

  private sorted(kind: LevelKind): Point[] {
    if (kind === 'level') {
      if (!this.levelSorted) {
        this.level.sort((x, y) => x.at - y.at);
        this.levelSorted = true;
      }
      return this.level;
    }
    if (!this.noiseSorted) {
      this.noise.sort((x, y) => x.at - y.at);
      this.noiseSorted = true;
    }
    return this.noise;
  }

  private prune(): void {
    const horizon = this.latest - (this.config.recentMs + this.config.baselineMs) - 60_000;
    const drop = (s: Point[]): Point[] => (s.length > 0 && (s[0]?.at ?? 0) < horizon ? s.filter((p) => p.at >= horizon) : s);
    // pruning keeps relative order; a series that was unsorted stays flagged until the next compare
    this.level = drop(this.level);
    this.noise = drop(this.noise);
  }

  private compareSeries(series: readonly Point[], now: number, threshold: number): SeriesResult {
    const c = this.config;
    const recentFrom = now - c.recentMs;
    const baseFrom = recentFrom - c.baselineMs;
    const recent: number[] = [];
    const base: number[] = [];
    for (const p of series) {
      if (p.at > recentFrom && p.at <= now) recent.push(p.v);
      else if (p.at > baseFrom && p.at <= recentFrom) base.push(p.v);
    }
    if (recent.length < c.minRecentSamples || base.length < c.minBaselineSamples) {
      return { delta: 0, ratio: 0, exceeded: false, onset: undefined };
    }
    const delta = median(recent) - median(base);
    const ratio = Math.abs(delta) / threshold;
    const exceeded = Math.abs(delta) >= threshold;
    return { delta, ratio, exceeded, onset: exceeded ? this.onset(series, baseFrom, now) : undefined };
  }

  /** step-change location: split of the samples in (from, now] with the largest standardised mean difference */
  private onset(series: readonly Point[], from: number, now: number): number | undefined {
    const pts = series.filter((p) => p.at > from && p.at <= now);
    const side = this.config.minOnsetSideSamples;
    const n = pts.length;
    if (n < 2 * side) return undefined;
    const prefix = new Array<number>(n + 1).fill(0);
    for (let i = 0; i < n; i++) prefix[i + 1] = (prefix[i] ?? 0) + (pts[i]?.v ?? 0);
    const total = prefix[n] ?? 0;
    let best = -1;
    let bestAt: number | undefined;
    for (let k = side; k <= n - side; k++) {
      const left = (prefix[k] ?? 0) / k;
      const right = (total - (prefix[k] ?? 0)) / (n - k);
      const score = Math.abs(right - left) * Math.sqrt((k * (n - k)) / n);
      if (score > best) {
        best = score;
        bestAt = pts[k]?.at;
      }
    }
    return bestAt;
  }
}

type SeriesResult = { delta: number; ratio: number; exceeded: boolean; onset: number | undefined };

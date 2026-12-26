import type { LevelReading } from './types';

export const MIN_DB = -100;
/** The noise floor never reports below this (digital silence would make every hiss "speech"). */
export const MIN_NOISE_FLOOR_DB = -80;
/** Speech is "active" when the level exceeds the noise floor by this margin. */
export const SPEECH_MARGIN_DB = 9;

/** dBFS of a 0..1 linear amplitude, floored at {@link MIN_DB}. */
export function dbFromLinear(v: number): number {
  return v > 1e-5 ? Math.max(MIN_DB, 20 * Math.log10(v)) : MIN_DB;
}

export function linearFromDb(db: number): number {
  return 10 ** (db / 20);
}

/** Heuristic voice-activity check used for latency estimation and "too quiet" feedback. */
export function isSpeechActive(rms: number, noiseFloorLinear: number): boolean {
  return dbFromLinear(rms) > dbFromLinear(noiseFloorLinear) + SPEECH_MARGIN_DB;
}

/** Running minimum of a signal over a sliding time window (monotonic deque, amortised O(1)). */
export class NoiseFloorEstimator {
  private times: number[] = [];
  private values: number[] = [];
  private head = 0;
  private readonly minLinear = linearFromDb(MIN_NOISE_FLOOR_DB);

  constructor(private readonly windowMs = 10_000) {}

  /** Feed a (smoothed) rms sample taken at `timeMs` (non-decreasing). */
  push(timeMs: number, rms: number): void {
    const v = Math.max(rms, this.minLinear);
    while (this.values.length > this.head && this.values[this.values.length - 1]! >= v) {
      this.values.pop();
      this.times.pop();
    }
    this.values.push(v);
    this.times.push(timeMs);
    while (this.times[this.head]! < timeMs - this.windowMs) this.head++;
    if (this.head > 1024 && this.head * 2 > this.times.length) {
      this.times = this.times.slice(this.head);
      this.values = this.values.slice(this.head);
      this.head = 0;
    }
  }

  /** Linear floor; the clamp minimum until the first sample. */
  get linear(): number {
    return this.values.length > this.head ? this.values[this.head]! : this.minLinear;
  }

  get db(): number {
    return dbFromLinear(this.linear);
  }

  reset(): void {
    this.times = [];
    this.values = [];
    this.head = 0;
  }
}

export type LevelMeterOptions = {
  /** duration of one pushed frame when `dtMs` is omitted (default 20) */
  frameMs?: number;
  /** attack time constant of the rms smoother (default 10 ms: effectively instant at 20 ms frames) */
  attackMs?: number;
  /** release time constant of rms and of the peak after its hold (default 300 ms) */
  releaseMs?: number;
  /** how long a peak is held before it releases (default 1000 ms) */
  peakHoldMs?: number;
  /** noise-floor window (default 10 000 ms) */
  noiseWindowMs?: number;
};

/**
 * Turns raw per-frame rms/peak into display-ready readings: fast attack / ~300 ms release on rms, peak with
 * ~1 s hold, plus a noise-floor estimate and speech-activity flag derived from the smoothed rms.
 */
export class LevelMeter {
  private readonly frameMs: number;
  private readonly attackMs: number;
  private readonly releaseMs: number;
  private readonly peakHoldMs: number;
  private readonly floor: NoiseFloorEstimator;
  private clock = 0;
  private rms = 0;
  private peak = 0;
  private peakHoldUntil = 0;
  private primed = false;

  constructor(opts: LevelMeterOptions = {}) {
    this.frameMs = opts.frameMs ?? 20;
    this.attackMs = opts.attackMs ?? 10;
    this.releaseMs = opts.releaseMs ?? 300;
    this.peakHoldMs = opts.peakHoldMs ?? 1000;
    this.floor = new NoiseFloorEstimator(opts.noiseWindowMs ?? 10_000);
  }

  /** Feed raw frame statistics; returns the smoothed reading. */
  push(rawRms: number, rawPeak: number, dtMs: number = this.frameMs): LevelReading {
    this.clock += dtMs;
    if (!this.primed) {
      // no smoothing ramp from zero on the very first frame (it would bias the noise floor low)
      this.primed = true;
      this.rms = rawRms;
    } else if (rawRms > this.rms) this.rms += (rawRms - this.rms) * (1 - Math.exp(-dtMs / this.attackMs));
    else this.rms = rawRms + (this.rms - rawRms) * Math.exp(-dtMs / this.releaseMs);

    if (rawPeak >= this.peak) {
      this.peak = rawPeak;
      this.peakHoldUntil = this.clock + this.peakHoldMs;
    } else if (this.clock > this.peakHoldUntil) {
      this.peak = Math.max(rawPeak, this.peak * Math.exp(-dtMs / this.releaseMs));
    }
    this.floor.push(this.clock, this.rms);
    return this.reading;
  }

  get reading(): LevelReading {
    return { rms: this.rms, peak: this.peak, db: dbFromLinear(this.rms) };
  }

  /** Linear noise floor (running min of the smoothed rms over the window, clamped at −80 dBFS). */
  get noiseFloor(): number {
    return this.floor.linear;
  }

  get noiseFloorDb(): number {
    return this.floor.db;
  }

  /** Smoothed rms is more than {@link SPEECH_MARGIN_DB} above the noise floor. */
  get speechActive(): boolean {
    return isSpeechActive(this.rms, this.floor.linear);
  }

  reset(): void {
    this.clock = 0;
    this.rms = 0;
    this.peak = 0;
    this.peakHoldUntil = 0;
    this.primed = false;
    this.floor.reset();
  }
}

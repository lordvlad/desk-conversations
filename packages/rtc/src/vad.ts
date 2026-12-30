import type { AudioSourceHandle } from '@dc/audio';

/** One 30 ms analysis frame. `t` = ms since the source started (sample clock of the handle); `p` = speech probability 0..1; `rms` linear 0..1. */
export type VadFrame = { t: number; speech: boolean; p: number; rms: number };

/**
 * Voice activity on one audio source. Matches `VoiceActivity` exported by `@dc/analysis` (`createVad`, Silero);
 * the host takes it as an injectable dependency, so the integrator can switch `createEnergyVad` to Silero.
 */
export type VoiceActivity = {
  subscribe(cb: (f: VadFrame) => void): () => void;
  close(): void;
};

export type VoiceActivityFactory = (handle: AudioSourceHandle) => VoiceActivity;

export const VAD_FRAME_SAMPLES = 480; // 30 ms at 16 kHz
const FRAME_MS = 30;
const FLOOR_CAP = 0.02;

export type EnergyVadOptions = {
  /** absolute floor below which nothing is speech (linear RMS) */
  minRms?: number;
  /** speech must exceed the tracked noise floor by this factor */
  floorRatio?: number;
  /** keep reporting speech for this long after the last loud frame */
  hangoverMs?: number;
};

/** Streaming energy detector: adaptive noise floor + hangover. Feed it any chunking of 16 kHz mono samples. */
export class EnergyVadCore {
  private pending = new Float32Array(VAD_FRAME_SAMPLES);
  private fill = 0;
  private startSample = 0;
  private floor = 0.004;
  private hang = 0;
  private readonly minRms: number;
  private readonly floorRatio: number;
  private readonly hangFrames: number;

  constructor(o: EnergyVadOptions = {}) {
    this.minRms = o.minRms ?? 0.01;
    this.floorRatio = o.floorRatio ?? 2.5;
    this.hangFrames = Math.ceil((o.hangoverMs ?? 150) / FRAME_MS);
  }

  push(samples: Float32Array): VadFrame[] {
    const out: VadFrame[] = [];
    let i = 0;
    while (i < samples.length) {
      const n = Math.min(VAD_FRAME_SAMPLES - this.fill, samples.length - i);
      this.pending.set(samples.subarray(i, i + n), this.fill);
      this.fill += n;
      i += n;
      if (this.fill === VAD_FRAME_SAMPLES) {
        out.push(this.analyse(this.pending, (this.startSample / 16000) * 1000));
        this.startSample += VAD_FRAME_SAMPLES;
        this.fill = 0;
      }
    }
    return out;
  }

  private analyse(frame: Float32Array, t: number): VadFrame {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
    const rms = Math.sqrt(sum / frame.length);
    const threshold = Math.max(this.minRms, this.floor * this.floorRatio);
    const loud = rms >= threshold;
    if (loud) {
      this.hang = this.hangFrames;
      // steady background noise is eventually absorbed into the floor (slowly, and never above FLOOR_CAP, so that
      // a lecturer who talks for minutes without pausing is still detected)
      this.floor = Math.min(FLOOR_CAP, this.floor * 0.998 + rms * 0.002);
    } else {
      // quiet frames: fast down, slow up
      this.floor = rms < this.floor ? rms * 0.5 + this.floor * 0.5 : this.floor * 0.98 + rms * 0.02;
      if (this.hang > 0) this.hang--;
    }
    const speech = loud || this.hang > 0;
    const p = loud ? Math.min(1, 0.5 + (rms / threshold - 1) * 0.25) : this.hang > 0 ? 0.5 : Math.min(0.49, (rms / threshold) * 0.4);
    return { t, speech, p, rms };
  }
}

/** Energy-based `VoiceActivity` used until Silero VAD is wired in. */
export function createEnergyVad(handle: AudioSourceHandle, options?: EnergyVadOptions): VoiceActivity {
  const core = new EnergyVadCore(options);
  const subs = new Set<(f: VadFrame) => void>();
  let baseMs: number | undefined;
  const off = handle.subscribe((frame, startSample) => {
    // frame times are ms since the *source* started (like Silero's), not since this detector was created
    baseMs ??= startSample / 16;
    for (const f of core.push(frame)) {
      const out = baseMs === 0 ? f : { ...f, t: f.t + baseMs };
      for (const cb of [...subs]) cb(out);
    }
  });
  return {
    subscribe(cb) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    close() {
      off();
      subs.clear();
    },
  };
}

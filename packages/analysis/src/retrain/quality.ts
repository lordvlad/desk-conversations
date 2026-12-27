import type { EmbeddingWindow, QualityFeedback, VoiceFrame } from '../speakers/contracts';
import { percentileSorted, rmsToDb } from './levels';

/** smoothed speech level below this (dBFS) ⇒ `tooQuiet` */
export const QUALITY_TOO_QUIET_DB = -42;
/** noise floor above this (dBFS) ⇒ `noisy` */
export const QUALITY_NOISY_FLOOR_DB = -38;
/** (speech level − noise floor) below this (dB) ⇒ `noisy` */
export const QUALITY_MIN_SNR_DB = 15;
/** any frame with a linear rms above this counts as clipping */
export const QUALITY_CLIP_RMS = 0.9;
/** `clipping` stays true for this long (audio ms) after the last clipping frame, so the UI can show it */
export const QUALITY_CLIP_HOLD_MS = 1000;
/** a window is clean when at least this share of its frames is speech */
export const QUALITY_CLEAN_SPEECH_RATIO = 0.8;
/** clean speech needed for `done` (ms) */
export const QUALITY_TARGET_MS = 6000;
/** time constant of the speech-level smoothing (ms) */
export const QUALITY_LEVEL_TAU_MS = 1500;
/** nominal frame length (ms); also the smoothing step when frames carry no usable timestamps */
export const QUALITY_FRAME_MS = 32;
/** speech frames needed before a level is reported (≈ 160 ms); before that the state is `waiting` */
export const QUALITY_MIN_SPEECH_FRAMES = 5;
/** non-speech frames needed before a noise floor is reported */
export const QUALITY_MIN_NOISE_FRAMES = 10;
/** the noise floor is the `QUALITY_NOISE_PERCENTILE` of the last `QUALITY_NOISE_FRAMES` non-speech frames (dBFS) */
export const QUALITY_NOISE_FRAMES = 250;
export const QUALITY_NOISE_PERCENTILE = 0.1;

export type QualityOptions = { targetMs?: number };

/**
 * Live recording-quality feedback for enrollment ("Who's here?") and quick-round recording (§5.3).
 *
 * Feed it every `VoiceFrame` (`feedFrame`) and every `EmbeddingWindow` (`feedWindow`) of the recorded source, in order.
 *  - state: `waiting` (no speech heard yet) → `tooQuiet` (smoothed speech level < −42 dBFS) → `noisy` (noise floor
 *    > −38 dBFS or speech − noise < 15 dB; only judged once a noise floor exists) → `ok`;
 *  - `clipping`: a frame with rms > 0.9 within the last second;
 *  - `cleanMs`: audio of full (non-short) windows with speechRatio ≥ 0.8, recorded while the state was `ok` and not
 *    clipping. Windows overlap (1.5 s window / 0.75 s hop), so only the audio *not yet counted* of each clean window
 *    is added: the first window counts fully, the following contiguous ones their new hop.
 *  - `done` once `cleanMs ≥ targetMs` (sticky until `reset`).
 */
export class QualityTracker {
  readonly targetMs: number;
  private speechEma: number | undefined;
  private speechFrames = 0;
  private noiseDbs: number[] = [];
  private lastClipT: number | undefined;
  private lastT: number | undefined;
  private clean = 0;
  private coveredUntil: number | undefined;
  private finished = false;

  constructor(opts: QualityOptions = {}) {
    this.targetMs = opts.targetMs !== undefined && opts.targetMs > 0 ? opts.targetMs : QUALITY_TARGET_MS;
  }

  feedFrame(frame: VoiceFrame): void {
    const dt = this.lastT !== undefined && frame.t > this.lastT ? Math.min(frame.t - this.lastT, 250) : QUALITY_FRAME_MS;
    this.lastT = frame.t;
    if (frame.rms > QUALITY_CLIP_RMS) this.lastClipT = frame.t;
    if (frame.speech) {
      this.speechFrames++;
      const alpha = 1 - Math.exp(-dt / QUALITY_LEVEL_TAU_MS);
      this.speechEma = this.speechEma === undefined ? frame.rms : this.speechEma + alpha * (frame.rms - this.speechEma);
    } else {
      this.noiseDbs.push(rmsToDb(frame.rms));
      if (this.noiseDbs.length > QUALITY_NOISE_FRAMES) this.noiseDbs.shift();
    }
  }

  /** feeds a window and returns the feedback after it. Windows must be fed in order. */
  feedWindow(w: EmbeddingWindow): QualityFeedback {
    const fb = this.feedback();
    if (fb.state === 'ok' && !fb.clipping && !w.short && w.speechRatio >= QUALITY_CLEAN_SPEECH_RATIO) {
      const from = this.coveredUntil === undefined ? w.t0 : Math.max(w.t0, this.coveredUntil);
      if (w.t1 > from) {
        this.clean += w.t1 - from;
        this.coveredUntil = w.t1;
      }
      if (this.clean >= this.targetMs) this.finished = true;
      return this.feedback();
    }
    return fb;
  }

  feedback(): QualityFeedback {
    const speechDb =
      this.speechEma !== undefined && this.speechFrames >= QUALITY_MIN_SPEECH_FRAMES ? rmsToDb(this.speechEma) : undefined;
    const noiseDb =
      this.noiseDbs.length >= QUALITY_MIN_NOISE_FRAMES
        ? percentileSorted([...this.noiseDbs].sort((a, b) => a - b), QUALITY_NOISE_PERCENTILE)
        : undefined;
    let state: QualityFeedback['state'];
    if (speechDb === undefined) state = 'waiting';
    else if (speechDb < QUALITY_TOO_QUIET_DB) state = 'tooQuiet';
    else if (noiseDb !== undefined && (noiseDb > QUALITY_NOISY_FLOOR_DB || speechDb - noiseDb < QUALITY_MIN_SNR_DB)) state = 'noisy';
    else state = 'ok';
    const clipping =
      this.lastClipT !== undefined && this.lastT !== undefined && this.lastT - this.lastClipT < QUALITY_CLIP_HOLD_MS;
    const fb: QualityFeedback = {
      state,
      cleanMs: this.clean,
      targetMs: this.targetMs,
      done: this.finished,
      clipping,
    };
    if (speechDb !== undefined) fb.speechDb = speechDb;
    if (noiseDb !== undefined) fb.noiseDb = noiseDb;
    return fb;
  }

  reset(): void {
    this.speechEma = undefined;
    this.speechFrames = 0;
    this.noiseDbs = [];
    this.lastClipT = undefined;
    this.lastT = undefined;
    this.clean = 0;
    this.coveredUntil = undefined;
    this.finished = false;
  }
}

/**
 * Pure logic of the playback-capture feed worklet (`nativePcmFeed.worklet.ts`): a bounded jitter buffer at the
 * capture rate (16 kHz) read out at the AudioContext rate with linear interpolation. Kept free of worklet
 * globals so it is unit-testable.
 */

export const FEED_PROCESSOR_NAME = 'dc-native-pcm-feed';
export const FEED_INPUT_RATE = 16000;
/** Hard bound on buffered audio: older samples are dropped beyond this (seconds). */
export const FEED_MAX_BUFFER_SECONDS = 1;
/** Audio that must be buffered before playback (re)starts after an underrun (seconds). */
export const FEED_PRIME_SECONDS = 0.06;

export type FeedStats = { underruns: number; droppedSamples: number };

export class PcmFeedPlayer {
  private readonly ring: Float32Array;
  private readonly step: number;
  private readonly primeSamples: number;
  /** total input samples written */
  private writeIndex = 0;
  /** fractional read position in input samples */
  private readPos = 0;
  private primed = false;
  readonly stats: FeedStats = { underruns: 0, droppedSamples: 0 };

  constructor(
    inputRate: number,
    readonly outputRate: number,
    maxBufferSeconds = FEED_MAX_BUFFER_SECONDS,
    primeSeconds = FEED_PRIME_SECONDS,
  ) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError('sample rates must be positive');
    this.ring = new Float32Array(Math.max(4, Math.round(inputRate * maxBufferSeconds)));
    this.step = inputRate / outputRate;
    this.primeSamples = Math.min(Math.round(inputRate * primeSeconds), this.ring.length - 2);
  }

  /** input samples currently buffered (fractional because of the read position) */
  get buffered(): number {
    return this.writeIndex - this.readPos;
  }

  /** Appends samples; whatever no longer fits into the bounded buffer is dropped from the *oldest* end. */
  write(samples: Float32Array): void {
    let src = samples;
    if (src.length > this.ring.length) {
      // a single chunk larger than the buffer: only its newest part can be kept
      this.stats.droppedSamples += src.length - this.ring.length;
      src = src.subarray(src.length - this.ring.length);
    }
    for (let i = 0; i < src.length; i++) this.ring[(this.writeIndex + i) % this.ring.length] = src[i]!;
    this.writeIndex += src.length;
    const oldest = this.writeIndex - this.ring.length;
    if (this.readPos < oldest) {
      this.stats.droppedSamples += Math.floor(oldest - this.readPos);
      this.readPos = oldest;
    }
  }

  /** Fills `out` with audio at the output rate; zeros while priming or on underrun. */
  render(out: Float32Array): void {
    const cap = this.ring.length;
    for (let i = 0; i < out.length; i++) {
      if (!this.primed) {
        if (this.buffered < this.primeSamples) {
          out[i] = 0;
          continue;
        }
        this.primed = true;
      }
      const i0 = Math.floor(this.readPos);
      if (i0 + 1 >= this.writeIndex) {
        // fewer than two samples left: hold position, emit silence, and re-prime before resuming
        out[i] = 0;
        this.primed = false;
        this.stats.underruns++;
        continue;
      }
      const frac = this.readPos - i0;
      const a = this.ring[i0 % cap]!;
      const b = this.ring[(i0 + 1) % cap]!;
      out[i] = a + (b - a) * frac;
      this.readPos += this.step;
    }
  }

  reset(): void {
    this.writeIndex = 0;
    this.readPos = 0;
    this.primed = false;
  }
}

export type FeedMessage = { type: 'pcm'; data: Float32Array } | { type: 'reset' };

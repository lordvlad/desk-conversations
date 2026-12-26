/** Sample rate of every PCM stream in the app (`PCM_SAMPLE_RATE` in `@dc/audio`). */
const SAMPLE_RATE = 16000;

/**
 * Keeps the most recent `seconds` (default 10) of mono 16 kHz PCM in a preallocated ring, addressed by the
 * absolute sample index used by `PcmConsumer` (`startSample` of the first sample of a frame).
 *
 * Frames are expected to arrive contiguously. A forward gap up to the buffer capacity is filled with silence so
 * that absolute indices stay valid; an overlap/backwards jump or a longer gap restarts the buffer at the new frame.
 */
export class ReplayBuffer {
  private readonly buf: Float32Array;
  /** absolute index of the first sample ever written since the last reset */
  private first = 0;
  /** absolute index one past the newest sample */
  private end = 0;
  private empty = true;

  constructor(seconds = 10, sampleRate = SAMPLE_RATE) {
    const capacity = Math.max(1, Math.round(seconds * sampleRate));
    this.buf = new Float32Array(capacity);
  }

  get capacity(): number {
    return this.buf.length;
  }

  /** Absolute index of the oldest held sample (== `endSample` when empty). */
  get startSample(): number {
    return this.empty ? this.end : Math.max(this.first, this.end - this.buf.length);
  }

  /** Absolute index one past the newest held sample. */
  get endSample(): number {
    return this.end;
  }

  /** Samples currently held. */
  get length(): number {
    return this.end - this.startSample;
  }

  /** Copies `frame` (which is only valid during the call) into the ring. */
  push(frame: Float32Array, startSample: number): void {
    if (frame.length === 0) return;
    if (this.empty) {
      this.first = this.end = startSample;
      this.empty = false;
    } else if (startSample !== this.end) {
      const gap = startSample - this.end;
      if (gap > 0 && gap <= this.buf.length) this.writeSilence(gap);
      else this.first = this.end = startSample;
    }
    this.write(frame);
  }

  /**
   * Audio from absolute sample `sample` up to the newest held sample, clamped to what is held. `startSample` is
   * the absolute index of `data[0]` (>= `sample` when older audio was dropped; the end index when nothing is held).
   */
  takeSince(sample: number): { data: Float32Array; startSample: number } {
    const from = Math.min(Math.max(sample, this.startSample), this.end);
    const n = this.end - from;
    const data = new Float32Array(n);
    if (n > 0) {
      const cap = this.buf.length;
      const i = from % cap;
      const n1 = Math.min(n, cap - i);
      data.set(this.buf.subarray(i, i + n1), 0);
      if (n1 < n) data.set(this.buf.subarray(0, n - n1), n1);
    }
    return { data, startSample: from };
  }

  clear(): void {
    this.empty = true;
    this.first = this.end = 0;
  }

  private write(frame: Float32Array): void {
    const cap = this.buf.length;
    let src = frame;
    let pos = this.end;
    if (src.length > cap) {
      pos += src.length - cap;
      src = src.subarray(src.length - cap);
    }
    const i = pos % cap;
    const n1 = Math.min(src.length, cap - i);
    this.buf.set(src.subarray(0, n1), i);
    if (n1 < src.length) this.buf.set(src.subarray(n1), 0);
    this.end += frame.length;
  }

  private writeSilence(n: number): void {
    const cap = this.buf.length;
    const i = this.end % cap;
    const n1 = Math.min(n, cap - i);
    this.buf.fill(0, i, i + n1);
    if (n1 < n) this.buf.fill(0, 0, n - n1);
    this.end += n;
  }
}

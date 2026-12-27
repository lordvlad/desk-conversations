/**
 * Re-chunks an arbitrary sequence of PCM frames (absolute `startSample` each) into fixed-size chunks (512 samples for
 * the Silero VAD). A discontinuity (a `startSample` that is not the end of the previous frame) drops the partial
 * chunk and realigns; `isGap` lets the caller react (e.g. end its current region) before pushing.
 */
export class FrameChunker {
  private readonly buf: Float32Array;
  private filled = 0;
  private bufStart = 0;
  private expected = -1;

  constructor(readonly size: number) {
    this.buf = new Float32Array(size);
  }

  /** `true` when a frame at `startSample` would not continue the previous one (the very first frame never does) */
  isGap(startSample: number): boolean {
    return this.expected >= 0 && startSample !== this.expected;
  }

  /** Calls `emit(chunk, startSample)` for every completed chunk (`chunk` is a fresh copy). */
  push(frame: Float32Array, startSample: number, emit: (chunk: Float32Array, startSample: number) => void): void {
    if (startSample !== this.expected) this.filled = 0;
    this.expected = startSample + frame.length;
    let offset = 0;
    while (offset < frame.length) {
      if (this.filled === 0) this.bufStart = startSample + offset;
      const take = Math.min(this.size - this.filled, frame.length - offset);
      this.buf.set(frame.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.size) {
        this.filled = 0;
        emit(this.buf.slice(), this.bufStart);
      }
    }
  }
}

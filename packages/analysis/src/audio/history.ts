import type { PcmReader } from './types';

/**
 * Minimal absolute-index sample history (the in-process counterpart of `PcmRing`): remembers the newest `capacity`
 * samples of one stream. Tolerates a non-zero first index; samples skipped by a gap read back as silence.
 */
export class PcmHistory implements PcmReader {
  private readonly data: Float32Array;
  /** oldest absolute index that was ever written (first write; earlier indices are not part of the stream) */
  private origin = 0;
  private cursor = 0;
  private empty = true;

  constructor(readonly capacity: number = 16000 * 30) {
    this.data = new Float32Array(capacity);
  }

  writeCursor(): number {
    return this.cursor;
  }

  write(frame: Float32Array, startSample: number): void {
    if (this.empty) {
      this.origin = startSample;
      this.cursor = startSample;
      this.empty = false;
    }
    if (startSample > this.cursor) this.zeroFill(this.cursor, startSample);
    let src = frame;
    let at = startSample;
    if (src.length > this.capacity) {
      at += src.length - this.capacity;
      src = src.subarray(src.length - this.capacity);
    }
    const pos = at % this.capacity;
    const first = Math.min(src.length, this.capacity - pos);
    this.data.set(first === src.length ? src : src.subarray(0, first), pos);
    if (first < src.length) this.data.set(src.subarray(first), 0);
    this.cursor = Math.max(this.cursor, startSample + frame.length);
  }

  /** Copies `[from, from+length)`; when older audio is gone the result starts at the oldest available sample. */
  read(from: number, length: number): { data: Float32Array; from: number; lost: number } {
    const oldest = Math.max(this.origin, this.cursor - this.capacity);
    const start = Math.max(from, oldest);
    const end = Math.min(from + length, this.cursor);
    const n = Math.max(0, end - start);
    const out = new Float32Array(n);
    for (let i = 0; i < n; ) {
      const pos = (start + i) % this.capacity;
      const take = Math.min(n - i, this.capacity - pos);
      out.set(this.data.subarray(pos, pos + take), i);
      i += take;
    }
    return { data: out, from: start, lost: Math.max(0, Math.min(start - from, length)) };
  }

  private zeroFill(from: number, to: number): void {
    const start = Math.max(from, to - this.capacity);
    for (let i = start; i < to; i++) this.data[i % this.capacity] = 0;
  }
}

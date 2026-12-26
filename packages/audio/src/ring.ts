import { PCM_SAMPLE_RATE, type PcmRing } from './types';

/**
 * Reader-side mirror of the shared ring layout written by `worklet/pcm-processor.worklet` (`RingWriter`):
 *   Int32[0] write cursor low 32 bits, Int32[1] cursor high bits, Int32[2] seqlock counter (odd while the
 *   writer updates [0]/[1]), Int32[3] reserved, then `capacity` Float32 samples at byte offset 16.
 * Sample with absolute index i lives at data[i % capacity]. The cursor is monotonic (total samples written).
 */
export const RING_HEADER_INT32 = 4;
export const RING_HEADER_BYTES = RING_HEADER_INT32 * 4;
/** 30 s of 16 kHz audio */
export const DEFAULT_RING_CAPACITY = PCM_SAMPLE_RATE * 30;

const TWO_32 = 4294967296;

type ReadResult = { data: Float32Array; from: number; lost: number };

/** Shared read logic: subclasses provide the data region and the (monotonic) write cursor. */
abstract class RingReader implements PcmRing {
  abstract readonly capacity: number;
  abstract readonly shared: { buffer: SharedArrayBuffer } | null;
  protected abstract readonly data: Float32Array;
  abstract writeCursor(): number;

  read(from: number, length: number): ReadResult {
    const cap = this.capacity;
    const cursor = this.writeCursor();
    let start = Math.max(0, from);
    let lost = 0;
    const oldest = Math.max(0, cursor - cap);
    if (start < oldest) {
      lost = oldest - start;
      start = oldest;
    }
    const end = Math.min(from + length, cursor);
    if (end <= start) return { data: new Float32Array(0), from: start, lost };
    const out = new Float32Array(end - start);
    this.copyOut(out, start);
    // The writer may have lapped us while copying: samples older than the new `oldest` are suspect.
    const oldest2 = Math.max(0, this.writeCursor() - cap);
    if (oldest2 > start) {
      const drop = Math.min(oldest2 - start, out.length);
      lost += drop;
      return { data: out.subarray(drop), from: start + drop, lost };
    }
    return { data: out, from: start, lost };
  }

  readRecent(seconds: number): Float32Array {
    const n = Math.min(Math.max(0, Math.round(seconds * PCM_SAMPLE_RATE)), this.capacity);
    const cursor = this.writeCursor();
    const from = Math.max(0, cursor - n);
    return this.read(from, cursor - from).data;
  }

  private copyOut(out: Float32Array, start: number): void {
    const cap = this.capacity;
    const pos = start % cap;
    const first = Math.min(out.length, cap - pos);
    out.set(this.data.subarray(pos, pos + first), 0);
    if (first < out.length) out.set(this.data.subarray(0, out.length - first), first);
  }
}

/**
 * Ring over a SharedArrayBuffer written by the worklet; readable from the main thread and from workers
 * (`SharedPcmRing.fromBuffer(handle.ring.shared.buffer)`). Each instance keeps its own last-seen cursor.
 */
export class SharedPcmRing extends RingReader {
  readonly capacity: number;
  readonly shared: { buffer: SharedArrayBuffer };
  protected readonly data: Float32Array;
  private readonly header: Int32Array;
  private lastSeen = -1;

  private constructor(buffer: SharedArrayBuffer) {
    super();
    if (buffer.byteLength < RING_HEADER_BYTES + 4) throw new RangeError('shared ring buffer too small');
    this.capacity = Math.floor((buffer.byteLength - RING_HEADER_BYTES) / 4);
    this.shared = { buffer };
    this.header = new Int32Array(buffer, 0, RING_HEADER_INT32);
    this.data = new Float32Array(buffer, RING_HEADER_BYTES, this.capacity);
  }

  static byteLength(capacity: number): number {
    return RING_HEADER_BYTES + capacity * 4;
  }

  /** Allocate a fresh zeroed ring (cursor 0). */
  static create(capacity: number = DEFAULT_RING_CAPACITY): SharedPcmRing {
    return new SharedPcmRing(new SharedArrayBuffer(SharedPcmRing.byteLength(capacity)));
  }

  /** Attach to a ring buffer created elsewhere (main thread or worker). */
  static fromBuffer(buffer: SharedArrayBuffer): SharedPcmRing {
    return new SharedPcmRing(buffer);
  }

  writeCursor(): number {
    const h = this.header;
    if (this.lastSeen < 0) {
      // First read: decode the 64-bit cursor consistently under the writer's seqlock.
      let c = 0;
      for (let spin = 0; spin < 10000; spin++) {
        const s1 = Atomics.load(h, 2);
        const lo = Atomics.load(h, 0) >>> 0;
        const hi = Atomics.load(h, 1);
        const s2 = Atomics.load(h, 2);
        c = hi * TWO_32 + lo;
        if (s1 === s2 && (s1 & 1) === 0) break;
      }
      this.lastSeen = c;
      return c;
    }
    // Later reads: extend the last-seen cursor by the unsigned 32-bit delta of the low word.
    const lo = Atomics.load(h, 0) >>> 0;
    const delta = (lo - (this.lastSeen >>> 0)) >>> 0;
    this.lastSeen += delta;
    return this.lastSeen;
  }
}

/** Plain-memory ring for the postMessage transport; the main thread appends frames via `write`. */
export class LocalPcmRing extends RingReader {
  readonly capacity: number;
  readonly shared = null;
  protected readonly data: Float32Array;
  private cursor = 0;

  constructor(capacity: number = DEFAULT_RING_CAPACITY) {
    super();
    this.capacity = capacity;
    this.data = new Float32Array(capacity);
  }

  writeCursor(): number {
    return this.cursor;
  }

  /** Append samples (any length; larger than capacity keeps the newest `capacity`). */
  write(frame: Float32Array): void {
    const cap = this.capacity;
    let src = frame;
    let cursor = this.cursor;
    if (src.length > cap) {
      cursor += src.length - cap;
      src = src.subarray(src.length - cap);
    }
    const pos = cursor % cap;
    const first = Math.min(src.length, cap - pos);
    this.data.set(first === src.length ? src : src.subarray(0, first), pos);
    if (first < src.length) this.data.set(src.subarray(first), 0);
    this.cursor = cursor + src.length;
  }
}

/** `isolated` (crossOriginIsolated + SharedArrayBuffer available) selects the shared ring. */
export function createRing(opts: { isolated: boolean; capacity?: number }): SharedPcmRing | LocalPcmRing {
  const capacity = opts.capacity ?? DEFAULT_RING_CAPACITY;
  return opts.isolated ? SharedPcmRing.create(capacity) : new LocalPcmRing(capacity);
}

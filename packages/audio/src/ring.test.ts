import { describe, expect, test } from 'bun:test';
import { createRing, LocalPcmRing, SharedPcmRing } from './ring';
import { loadWorklet } from './worklet-harness';
import type { PcmRing } from './types';

const { RingWriter } = await loadWorklet();

/** Deterministic exactly-representable sample for absolute index i. */
const sampleAt = (i: number) => (i % 4096) / 4096;
const frameAt = (from: number, n: number) => Float32Array.from({ length: n }, (_, k) => sampleAt(from + k));

type Rig = { ring: PcmRing; write(frame: Float32Array): void; reader(): PcmRing };

const rigs: Record<string, (capacity: number, startCursor?: number) => Rig> = {
  local: (capacity) => {
    const ring = new LocalPcmRing(capacity);
    return { ring, write: (f) => ring.write(f), reader: () => ring };
  },
  // shared ring written by the worklet's RingWriter, read through SharedPcmRing
  shared: (capacity, startCursor = 0) => {
    const sab = new SharedArrayBuffer(SharedPcmRing.byteLength(capacity));
    const writer = new RingWriter(sab, capacity, startCursor);
    return { ring: SharedPcmRing.fromBuffer(sab), write: (f) => writer.write(f), reader: () => SharedPcmRing.fromBuffer(sab) };
  },
};

describe.each(Object.keys(rigs))('%s ring', (name) => {
  const make = rigs[name]!;

  test('read returns what was written, in order', () => {
    const { ring, write } = make(1000);
    write(frameAt(0, 320));
    write(frameAt(320, 320));
    expect(ring.writeCursor()).toBe(640);
    const r = ring.read(100, 400);
    expect(r.from).toBe(100);
    expect(r.lost).toBe(0);
    expect(r.data).toEqual(frameAt(100, 400));
  });

  test('reads spanning the wrap point are contiguous', () => {
    const { ring, write } = make(1000);
    for (let i = 0; i < 5; i++) write(frameAt(i * 320, 320)); // 1600 written, ring holds [600,1600)
    const r = ring.read(900, 500);
    expect(r.lost).toBe(0);
    expect(r.data).toEqual(frameAt(900, 500));
    expect(ring.read(600, 1000).data).toEqual(frameAt(600, 1000));
  });

  test('overrun reports lost samples and starts at the oldest available one', () => {
    const { ring, write } = make(1000);
    for (let i = 0; i < 5; i++) write(frameAt(i * 320, 320));
    const r = ring.read(100, 800);
    expect(r.lost).toBe(500); // oldest available = 1600 - 1000 = 600
    expect(r.from).toBe(600);
    expect(r.data).toEqual(frameAt(600, 300)); // requested range ended at 900
  });

  test('reading past the write cursor returns only what exists', () => {
    const { ring, write } = make(1000);
    write(frameAt(0, 320));
    expect(ring.read(300, 100).data).toEqual(frameAt(300, 20));
    const empty = ring.read(320, 50);
    expect(empty.data.length).toBe(0);
    expect(empty.lost).toBe(0);
  });

  test('readRecent returns the newest samples and clamps to what is available', () => {
    const { ring, write } = make(16000);
    for (let i = 0; i < 10; i++) write(frameAt(i * 320, 320));
    expect(ring.readRecent(0.05)).toEqual(frameAt(3200 - 800, 800));
    expect(ring.readRecent(5)).toEqual(frameAt(0, 3200));
    for (let i = 10; i < 60; i++) write(frameAt(i * 320, 320)); // 19200 written > capacity
    expect(ring.readRecent(60)).toEqual(frameAt(19200 - 16000, 16000));
  });

  test('independent readers observe the same stream', () => {
    const { ring, write, reader } = make(2000);
    const other = reader();
    write(frameAt(0, 640));
    expect(ring.writeCursor()).toBe(640);
    expect(other.writeCursor()).toBe(640);
    write(frameAt(640, 640));
    expect(other.read(0, 1280).data).toEqual(frameAt(0, 1280));
  });
});

describe('shared ring cursor beyond 32 bits', () => {
  const capacity = 4800;
  const start = 2 ** 32 - 640; // two frames before the low word wraps

  test('a reader attached before the wrap follows the monotonic cursor across it', () => {
    const { ring, write } = rigs.shared!(capacity, start);
    expect(ring.writeCursor()).toBe(start);
    for (let i = 0; i < 6; i++) {
      write(frameAt(start + i * 320, 320));
      expect(ring.writeCursor()).toBe(start + (i + 1) * 320);
    }
    expect(ring.writeCursor()).toBeGreaterThan(2 ** 32);
    const r = ring.read(start + 500, 1000);
    expect(r.from).toBe(start + 500);
    expect(r.data).toEqual(frameAt(start + 500, 1000));
  });

  test('a reader attached after the wrap decodes the high word', () => {
    for (const cursor of [2 ** 32 + 12345, 3 * 2 ** 32 + 7, 5 * 2 ** 32 - 1]) {
      const { ring, write, reader } = rigs.shared!(capacity, cursor);
      write(frameAt(cursor, 320));
      const late = reader();
      expect(late.writeCursor()).toBe(cursor + 320);
      expect(late.read(cursor, 320).data).toEqual(frameAt(cursor, 320));
      expect(ring.writeCursor()).toBe(cursor + 320);
    }
  });

  test('a late reader reading within the wrapped ring reports lost correctly', () => {
    const { write, reader } = rigs.shared!(capacity, start);
    for (let i = 0; i < 30; i++) write(frameAt(start + i * 320, 320)); // 9600 samples, ring holds 4800
    const late = reader();
    const cursor = start + 9600;
    expect(late.writeCursor()).toBe(cursor);
    const r = late.read(start, 100);
    expect(r.lost).toBe(cursor - capacity - start);
    expect(r.data.length).toBe(0); // requested range is entirely gone
  });
});

describe('createRing', () => {
  test('isolated → shared ring with an exposed SharedArrayBuffer', () => {
    const ring = createRing({ isolated: true, capacity: 1600 });
    expect(ring).toBeInstanceOf(SharedPcmRing);
    expect(ring.shared!.buffer.byteLength).toBe(SharedPcmRing.byteLength(1600));
    expect(SharedPcmRing.fromBuffer(ring.shared!.buffer).capacity).toBe(1600);
  });

  test('non-isolated → local ring without shared memory (30 s default)', () => {
    const ring = createRing({ isolated: false });
    expect(ring).toBeInstanceOf(LocalPcmRing);
    expect(ring.shared).toBeNull();
    expect(ring.capacity).toBe(16000 * 30);
  });
});

describe('LocalPcmRing', () => {
  test('writes longer than the capacity keep the newest samples', () => {
    const ring = new LocalPcmRing(100);
    ring.write(frameAt(0, 250));
    expect(ring.writeCursor()).toBe(250);
    expect(ring.read(150, 100).data).toEqual(frameAt(150, 100));
    expect(ring.read(0, 250).lost).toBe(150);
  });
});

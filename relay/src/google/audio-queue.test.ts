import { describe, expect, test } from 'bun:test';
import { AudioQueue } from './audio-queue';

const bytes = (n: number, start = 0): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);

function drain(q: AudioQueue): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let c = q.take(); c; c = q.take()) out.push(c);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('AudioQueue', () => {
  test('splits large frames into chunks <= limit without losing or reordering bytes', () => {
    const q = new AudioQueue(1_000_000, 1000);
    const input = bytes(4500);
    q.push(input);
    const chunks = drain(q);
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 1000, 1000, 500]);
    expect(concat(chunks)).toEqual(input);
    expect(q.bytes).toBe(0);
  });

  test('coalesces small frames up to the chunk limit', () => {
    const q = new AudioQueue(1_000_000, 1000);
    const parts = Array.from({ length: 5 }, (_, i) => bytes(640, i * 640));
    for (const p of parts) q.push(p);
    const chunks = drain(q);
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 1000, 200]);
    expect(concat(chunks)).toEqual(concat(parts));
  });

  test('returns undefined when empty', () => {
    expect(new AudioQueue(100, 10).take()).toBeUndefined();
  });

  test('keeps sample alignment: odd trailing bytes are carried into the next frame', () => {
    const q = new AudioQueue(1_000_000, 1000);
    q.push(bytes(5));
    expect(q.bytes).toBe(4);
    q.push(bytes(4, 5));
    const out = concat(drain(q));
    expect(out).toEqual(bytes(8)); // one carried byte (4) was re-joined with the next frame; byte 8 is carried again
    expect(out.length % 2).toBe(0);
  });

  test('drops the OLDEST audio when over the limit and counts it', () => {
    const q = new AudioQueue(100, 40);
    q.push(bytes(60, 0));
    q.push(bytes(60, 60)); // 120 queued -> drop 20 oldest
    expect(q.bytes).toBe(100);
    expect(q.droppedBytes).toBe(20);
    const out = concat(drain(q));
    expect(out).toEqual(bytes(100, 20));
  });

  test('a single oversized frame keeps only its newest bytes, aligned', () => {
    const q = new AudioQueue(100, 40);
    q.push(bytes(251, 0)); // 250 usable bytes, 1 carried
    expect(q.bytes).toBeLessThanOrEqual(100);
    const out = concat(drain(q));
    expect(out.length % 2).toBe(0);
    expect(out).toEqual(bytes(100, 150));
    expect(q.droppedBytes).toBe(150);
  });

  test('rejects invalid limits', () => {
    expect(() => new AudioQueue(1, 10)).toThrow();
    expect(() => new AudioQueue(100, 7)).toThrow();
  });
});

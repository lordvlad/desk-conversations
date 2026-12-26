import { describe, expect, test } from 'bun:test';
import { ReplayBuffer } from './replay';

/** frame whose samples equal their absolute index, so content checks are exact */
const ramp = (start: number, n: number): Float32Array => Float32Array.from({ length: n }, (_, i) => start + i);

describe('ReplayBuffer', () => {
  test('returns audio since a sample, concatenated in order', () => {
    const b = new ReplayBuffer(1, 1000);
    for (let s = 0; s < 500; s += 100) b.push(ramp(s, 100), s);
    const r = b.takeSince(250);
    expect(r.startSample).toBe(250);
    expect(Array.from(r.data)).toEqual(Array.from(ramp(250, 250)));
  });

  test('keeps only the most recent capacity and clamps requests to what is held', () => {
    const b = new ReplayBuffer(1, 1000); // 1000 samples
    for (let s = 0; s < 3500; s += 100) b.push(ramp(s, 100), s);
    expect(b.length).toBe(1000);
    expect(b.startSample).toBe(2500);
    expect(b.endSample).toBe(3500);
    const r = b.takeSince(0);
    expect(r.startSample).toBe(2500);
    expect(r.data.length).toBe(1000);
    expect(r.data[0]).toBe(2500);
    expect(r.data[999]).toBe(3499);
  });

  test('wrap-around reads are contiguous and frames larger than the buffer keep their tail', () => {
    const b = new ReplayBuffer(1, 1000);
    b.push(ramp(0, 700), 0);
    b.push(ramp(700, 600), 700); // wraps
    const r = b.takeSince(500);
    expect(r.startSample).toBe(500);
    expect(Array.from(r.data)).toEqual(Array.from(ramp(500, 800)));
    b.push(ramp(1300, 2500), 1300);
    const big = b.takeSince(0);
    expect(big.startSample).toBe(2800);
    expect(Array.from(big.data)).toEqual(Array.from(ramp(2800, 1000)));
  });

  test('nothing newer than the request → empty data; empty buffer → empty', () => {
    const b = new ReplayBuffer(1, 1000);
    expect(b.takeSince(0).data.length).toBe(0);
    b.push(ramp(0, 100), 0);
    const r = b.takeSince(100);
    expect(r.data.length).toBe(0);
    expect(r.startSample).toBe(100);
    expect(b.takeSince(5000).data.length).toBe(0);
  });

  test('copies frames (the producer may reuse its buffer)', () => {
    const b = new ReplayBuffer(1, 1000);
    const frame = ramp(0, 10);
    b.push(frame, 0);
    frame.fill(-1);
    expect(b.takeSince(0).data[3]).toBe(3);
  });

  test('a short forward gap is filled with silence, a long gap or rewind restarts', () => {
    const b = new ReplayBuffer(1, 1000);
    b.push(ramp(1, 10), 0);
    b.push(ramp(1, 10), 15); // 5 missing samples
    const r = b.takeSince(0);
    expect(r.data.length).toBe(25);
    expect(Array.from(r.data.subarray(10, 15))).toEqual([0, 0, 0, 0, 0]);
    b.push(ramp(1, 10), 100_000);
    expect(b.startSample).toBe(100_000);
    expect(b.length).toBe(10);
    b.push(ramp(1, 10), 50);
    expect(b.startSample).toBe(50);
  });

  test('clear empties the buffer', () => {
    const b = new ReplayBuffer(1, 1000);
    b.push(ramp(0, 100), 0);
    b.clear();
    expect(b.length).toBe(0);
    expect(b.takeSince(0).data.length).toBe(0);
  });

  test('default is 10 s of 16 kHz audio', () => {
    expect(new ReplayBuffer().capacity).toBe(160_000);
  });
});

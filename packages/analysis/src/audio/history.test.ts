import { describe, expect, test } from 'bun:test';
import { PcmHistory } from './history';

const ramp = (start: number, n: number): Float32Array => Float32Array.from({ length: n }, (_, i) => start + i);

describe('PcmHistory', () => {
  test('reads back what was written, across the wrap-around', () => {
    const h = new PcmHistory(100);
    h.write(ramp(0, 70), 0);
    h.write(ramp(70, 60), 70);
    expect(h.writeCursor()).toBe(130);
    const r = h.read(50, 80);
    expect(r.lost).toBe(0);
    expect(r.from).toBe(50);
    expect(r.data).toEqual(ramp(50, 80));
  });

  test('older samples are reported as lost; the result starts at the oldest available sample', () => {
    const h = new PcmHistory(100);
    h.write(ramp(0, 250), 0);
    const r = h.read(120, 60);
    expect(r.lost).toBe(30);
    expect(r.from).toBe(150);
    expect(r.data).toEqual(ramp(150, 30));
  });

  test('a stream attached mid-way starts at its first sample; reads past the cursor are short', () => {
    const h = new PcmHistory(1000);
    h.write(ramp(5000, 100), 5000);
    expect(h.read(5000, 50).data).toEqual(ramp(5000, 50));
    expect(h.read(5090, 50).data).toEqual(ramp(5090, 10));
  });

  test('samples skipped by a gap read as silence', () => {
    const h = new PcmHistory(1000);
    h.write(ramp(1, 10), 0);
    h.write(ramp(100, 10), 20);
    const r = h.read(8, 14);
    expect([...r.data]).toEqual([9, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 101]);
  });
});

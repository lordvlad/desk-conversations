import { describe, expect, test } from 'bun:test';
import { LinearResampler, bytesToBase64, floatToPcm16, pcm16Bytes } from './pcm';

describe('pcm helpers', () => {
  test('floatToPcm16 clips and scales asymmetrically like int16 requires', () => {
    expect([...floatToPcm16(Float32Array.of(0, 1, -1, 2, -2, 0.5))]).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });
  test('pcm16Bytes is little-endian', () => {
    expect([...pcm16Bytes(Int16Array.of(1, -2, 0x1234))]).toEqual([1, 0, 0xfe, 0xff, 0x34, 0x12]);
  });
  test('bytesToBase64 matches Buffer for sizes around the chunk boundary', () => {
    for (const n of [0, 1, 2, 3, 0x7fff, 0x8000, 0x8001, 100_000]) {
      const b = new Uint8Array(n).map((_, i) => (i * 31) & 0xff);
      expect(bytesToBase64(b)).toBe(Buffer.from(b).toString('base64'));
    }
  });
});

describe('LinearResampler 16 kHz → 24 kHz', () => {
  test('produces 3 samples per 2 input samples and interpolates linearly', () => {
    const r = new LinearResampler(16000, 24000);
    const out = r.process(Float32Array.of(0, 1, 2, 3));
    expect(out.length).toBe(6);
    // output k sits at input position k·2/3 of [0, 1, 2, 3] (the sample before the first input counts as 0)
    expect([...out].map((v) => +v.toFixed(4))).toEqual([0, 0, 0.3333, 1, 1.6667, 2.3333]);
  });
  test('is continuous across chunk boundaries (same output as one big chunk)', () => {
    const input = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 7));
    const whole = new LinearResampler(16000, 24000).process(input);
    const parts = new LinearResampler(16000, 24000);
    const pieces = [input.subarray(0, 100), input.subarray(100, 101), input.subarray(101, 333), input.subarray(333)].map((p) => parts.process(p));
    const joined = Float32Array.from(pieces.flatMap((p) => [...p]));
    expect(joined.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i++) expect(joined[i]!).toBeCloseTo(whole[i]!, 6);
    expect(whole.length).toBe(720);
  });
});

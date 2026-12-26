import { describe, expect, test } from 'bun:test';
import { loadWorklet } from './worklet-harness';

const { Resampler } = await loadWorklet();

function sine(freq: number, rate: number, n: number, amp = 1): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return x;
}

function resample(input: Float32Array, rate: number, chunk = 128): Float32Array {
  const r = new Resampler(rate, 16000);
  const parts: Float32Array[] = [];
  for (let i = 0; i < input.length; i += chunk) parts.push(Float32Array.from(r.process(input.subarray(i, i + chunk))));
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

/** Goertzel power at `freq`. */
function power(x: Float32Array, freq: number, rate: number): number {
  const w = (2 * Math.PI * freq) / rate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const s = x[i]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / x.length;
}

function dominant(x: Float32Array, rate: number): number {
  let best = 0;
  let bestP = -1;
  for (let f = 50; f < rate / 2; f += 10) {
    const p = power(x, f, rate);
    if (p > bestP) (bestP = p), (best = f);
  }
  return best;
}

function rms(x: Float32Array): number {
  let s = 0;
  for (const v of x) s += v * v;
  return Math.sqrt(s / x.length);
}

describe('Resampler', () => {
  for (const rate of [48000, 44100]) {
    for (const freq of [440, 5000]) {
      test(`${freq} Hz sine at ${rate} Hz keeps its frequency and level`, () => {
        const input = sine(freq, rate, rate); // 1 s
        const out = resample(input, rate);
        const expected = (input.length * 16000) / rate;
        expect(out.length).toBeLessThanOrEqual(expected);
        expect(out.length).toBeGreaterThan(expected - 30); // kernel look-ahead only
        const steady = out.subarray(200);
        expect(Math.abs(dominant(steady, 16000) - freq)).toBeLessThanOrEqual(10);
        // passband gain within 0.2 dB
        expect(20 * Math.log10(rms(steady) / (1 / Math.SQRT2))).toBeGreaterThan(-0.2);
        expect(20 * Math.log10(rms(steady) / (1 / Math.SQRT2))).toBeLessThan(0.2);
      });
    }
  }

  test('a 12 kHz tone at 48 kHz is attenuated by more than 40 dB', () => {
    const out = resample(sine(12000, 48000, 48000), 48000);
    const attenuation = 20 * Math.log10(rms(out.subarray(200)) / (1 / Math.SQRT2));
    expect(attenuation).toBeLessThan(-40);
  });

  test('a 20 kHz tone at 44.1 kHz is attenuated by more than 40 dB', () => {
    const out = resample(sine(20000, 44100, 44100), 44100);
    expect(20 * Math.log10(rms(out.subarray(200)) / (1 / Math.SQRT2))).toBeLessThan(-40);
  });

  test('output does not depend on how the input is chunked (state carried across quanta)', () => {
    const input = sine(1234, 44100, 20000, 0.8);
    const whole = resample(input, 44100, input.length);
    for (const chunk of [1, 7, 128, 441]) {
      const out = resample(input, 44100, chunk);
      expect(out.length).toBe(whole.length);
      for (let i = 0; i < out.length; i++) expect(Math.abs(out[i]! - whole[i]!)).toBeLessThan(1e-6);
    }
  });

  test('no discontinuities at quantum boundaries', () => {
    const out = resample(sine(440, 48000, 48000), 48000);
    const maxStep = (2 * Math.PI * 440) / 16000; // steepest slope of a unit sine per output sample
    for (let i = 1; i < out.length; i++) expect(Math.abs(out[i]! - out[i - 1]!)).toBeLessThan(maxStep * 1.05);
  });

  test('constant input resolves to the same constant (unity DC gain at every phase)', () => {
    const out = resample(new Float32Array(44100).fill(0.5), 44100);
    for (let i = 300; i < out.length; i++) expect(Math.abs(out[i]! - 0.5)).toBeLessThan(2e-3);
  });

  test('16 kHz input is passed through unchanged', () => {
    const input = sine(700, 16000, 1000, 0.6);
    const out = resample(input, 16000, 128);
    expect(out.length).toBe(input.length);
    expect(out).toEqual(input);
  });

  test('upsampling from 8 kHz keeps the tone', () => {
    const out = resample(sine(1000, 8000, 8000), 8000);
    expect(Math.abs(out.length - 16000)).toBeLessThan(40);
    expect(Math.abs(dominant(out.subarray(200), 16000) - 1000)).toBeLessThanOrEqual(10);
  });
});

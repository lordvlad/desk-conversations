import { describe, expect, test } from 'bun:test';
import {
  FBANK_BINS,
  FBANK_EPSILON,
  Fft,
  FbankExtractor,
  computeFbank,
  fbankFrameCount,
  hzToMel,
  melFilterbank,
} from './fbank';

const sine = (hz: number, seconds: number, amp: number): Float32Array => {
  const out = new Float32Array(Math.round(16000 * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / 16000);
  return out;
};

describe('frame count (snip edges, 25 ms / 10 ms)', () => {
  test.each([
    [0, 0],
    [399, 0],
    [400, 1],
    [559, 1],
    [560, 2],
    [16000, 98],
    [24000, 148],
  ])('%d samples → %d frames', (samples, frames) => {
    expect(fbankFrameCount(samples)).toBe(frames);
    const fb = computeFbank(new Float32Array(samples));
    expect(fb.frames).toBe(frames);
    expect(fb.data.length).toBe(frames * FBANK_BINS);
  });
});

describe('FFT', () => {
  test('matches a naive DFT', () => {
    const n = 32;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      re[i] = Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1);
      im[i] = 0.1 * i - 1;
    }
    const expRe = new Float64Array(n);
    const expIm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      for (let t = 0; t < n; t++) {
        const a = (-2 * Math.PI * k * t) / n;
        expRe[k]! += re[t]! * Math.cos(a) - im[t]! * Math.sin(a);
        expIm[k]! += re[t]! * Math.sin(a) + im[t]! * Math.cos(a);
      }
    }
    new Fft(n).transform(re, im);
    for (let k = 0; k < n; k++) {
      expect(re[k]!).toBeCloseTo(expRe[k]!, 9);
      expect(im[k]!).toBeCloseTo(expIm[k]!, 9);
    }
  });

  test('rejects sizes that are not a power of two', () => {
    expect(() => new Fft(100)).toThrow(RangeError);
  });
});

describe('mel filterbank (Kaldi)', () => {
  const bank = melFilterbank();

  test('80 non-empty triangles with peak ≤ 1 and strictly increasing centroids', () => {
    expect(bank.length).toBe(80);
    let prev = -1;
    for (const f of bank) {
      expect(f.weights.length).toBeGreaterThan(0);
      let sum = 0;
      let moment = 0;
      f.weights.forEach((w, i) => {
        expect(w).toBeGreaterThanOrEqual(0);
        expect(w).toBeLessThanOrEqual(1);
        sum += w;
        moment += w * (f.start + i);
      });
      expect(sum).toBeGreaterThan(0);
      expect(moment / sum).toBeGreaterThan(prev);
      prev = moment / sum;
    }
  });

  test('uses the 256 non-Nyquist bins and covers 20 Hz … 8 kHz', () => {
    const last = bank[79]!;
    expect(last.start + last.weights.length).toBeLessThanOrEqual(256);
    expect(last.start + last.weights.length).toBeGreaterThan(250);
    // 20 Hz is below FFT bin 1 (31.25 Hz): DC never contributes
    expect(bank[0]!.start).toBeGreaterThanOrEqual(1);
  });

  test('filters get wider with frequency (mel spacing)', () => {
    expect(bank[79]!.weights.length).toBeGreaterThan(bank[0]!.weights.length * 5);
  });

  test('mel scale anchor: 1000 Hz ≈ 999.99 mel', () => {
    expect(hzToMel(1000)).toBeCloseTo(1000, 0);
  });
});

describe('fbank values', () => {
  const extractor = new FbankExtractor();

  test('a constant signal has no energy after DC removal → log floor in every bin', () => {
    const fb = extractor.compute(new Float32Array(4000).fill(0.3), { cmn: false });
    for (const v of fb.data) expect(v).toBeCloseTo(Math.log(FBANK_EPSILON), 5);
  });

  test('CMN leaves every bin with zero mean over time', () => {
    const noise = new Float32Array(8000);
    let s = 7;
    for (let i = 0; i < noise.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      noise[i] = (s / 0xffffffff - 0.5) * 0.4 * (1 + Math.sin(i / 900));
    }
    const fb = extractor.compute(noise);
    for (let b = 0; b < FBANK_BINS; b++) {
      let m = 0;
      for (let f = 0; f < fb.frames; f++) m += fb.data[f * FBANK_BINS + b]!;
      expect(Math.abs(m / fb.frames)).toBeLessThan(1e-4);
    }
  });

  test('pre-emphasis boosts high frequencies: equal-amplitude 7 kHz tone has more energy than a 200 Hz tone', () => {
    const low = extractor.compute(sine(200, 0.2, 0.3), { cmn: false });
    const high = extractor.compute(sine(7000, 0.2, 0.3), { cmn: false });
    const peak = (fb: { data: Float32Array }) => Math.max(...fb.data);
    expect(peak(high)).toBeGreaterThan(peak(low) + 3);
  });

  test('a 1 kHz sine peaks in the mel bin that contains 1 kHz', () => {
    const fb = extractor.compute(sine(1000, 0.5, 0.5), { cmn: false });
    const mid = Math.floor(fb.frames / 2);
    const row = fb.data.subarray(mid * FBANK_BINS, (mid + 1) * FBANK_BINS);
    let arg = 0;
    row.forEach((v, i) => {
      if (v > row[arg]!) arg = i;
    });
    const delta = (hzToMel(8000) - hzToMel(20)) / 81;
    const expected = (hzToMel(1000) - hzToMel(20)) / delta - 1; // fractional bin index of the 1 kHz centre
    expect(Math.abs(arg - expected)).toBeLessThanOrEqual(1);
    // and the peak towers over far-away bins
    expect(row[arg]! - row[75]!).toBeGreaterThan(8);
    expect(row[arg]! - row[5]!).toBeGreaterThan(8);
  });

  test('the waveform is scaled to int16 range before the log (amplitude ×2 → +2·ln2 in every bin)', () => {
    const a = extractor.compute(sine(500, 0.1, 0.1), { cmn: false });
    const b = extractor.compute(sine(500, 0.1, 0.2), { cmn: false });
    const f = 3;
    const bin = 20;
    expect(b.data[f * FBANK_BINS + bin]! - a.data[f * FBANK_BINS + bin]!).toBeCloseTo(2 * Math.LN2, 3);
    // int16-scaled sine of amplitude 0.1 has a large positive log energy (unscaled it would be negative)
    expect(Math.max(...a.data)).toBeGreaterThan(15);
  });

  test('extractor reuse is deterministic', () => {
    const x = sine(300, 0.3, 0.2);
    expect(extractor.compute(x).data).toEqual(new FbankExtractor().compute(x).data);
  });
});

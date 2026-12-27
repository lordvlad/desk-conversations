/**
 * Kaldi-compatible log-mel filterbank (pure, DOM-free) as used by WeSpeaker:
 * 16 kHz, waveform × 32768, 25 ms frames / 10 ms shift (snip edges), DC removal, pre-emphasis 0.97, Hamming window,
 * zero-padded FFT 512, power spectrum, 80 Kaldi mel bins (20 Hz … Nyquist), log(max(·, ε)), then per-bin mean
 * subtraction over time (CMN).
 */

export const FBANK_SAMPLE_RATE = 16000;
export const FBANK_FRAME_LENGTH = 400; // 25 ms
export const FBANK_FRAME_SHIFT = 160; // 10 ms
export const FBANK_FFT_SIZE = 512;
export const FBANK_BINS = 80;
export const FBANK_LOW_HZ = 20;
export const FBANK_PREEMPH = 0.97;
/** float32 epsilon, Kaldi's floor before the log */
export const FBANK_EPSILON = 1.1920928955078125e-7;
const WAVEFORM_SCALE = 32768;

export type FbankOptions = {
  /** subtract the per-bin mean over time (default true) */
  cmn?: boolean;
};

export type Fbank = { data: Float32Array; frames: number; bins: number };

/** Number of Kaldi frames (snip edges) for `samples` samples. */
export function fbankFrameCount(samples: number): number {
  return samples < FBANK_FRAME_LENGTH ? 0 : 1 + Math.floor((samples - FBANK_FRAME_LENGTH) / FBANK_FRAME_SHIFT);
}

export const hzToMel = (hz: number): number => 1127 * Math.log(1 + hz / 700);

/**
 * Kaldi mel filterbank as `bins` sparse triangles over the first `fftSize/2` FFT bins (the Nyquist bin is not used,
 * exactly like Kaldi). Returns per-filter `{start, weights}`.
 */
export function melFilterbank(
  bins: number = FBANK_BINS,
  fftSize: number = FBANK_FFT_SIZE,
  sampleRate: number = FBANK_SAMPLE_RATE,
  lowHz: number = FBANK_LOW_HZ,
  highHz: number = sampleRate / 2,
): { start: number; weights: Float64Array }[] {
  const numFft = fftSize / 2;
  const binWidth = sampleRate / fftSize;
  const melLow = hzToMel(lowHz);
  const melHigh = hzToMel(highHz);
  const delta = (melHigh - melLow) / (bins + 1);
  const out: { start: number; weights: Float64Array }[] = [];
  for (let b = 0; b < bins; b++) {
    const left = melLow + b * delta;
    const center = melLow + (b + 1) * delta;
    const right = melLow + (b + 2) * delta;
    let first = -1;
    let last = -1;
    const w = new Float64Array(numFft);
    for (let i = 0; i < numFft; i++) {
      const mel = hzToMel(binWidth * i);
      if (mel > left && mel < right) {
        w[i] = mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center);
        if (first < 0) first = i;
        last = i;
      }
    }
    out.push(first < 0 ? { start: 0, weights: new Float64Array(0) } : { start: first, weights: w.slice(first, last + 1) });
  }
  return out;
}

/** In-place iterative radix-2 complex FFT (forward). */
export class Fft {
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  constructor(readonly size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new RangeError('FFT size must be a power of two');
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size);
    }
  }

  transform(re: Float64Array, im: Float64Array): void {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i]!;
      if (j > i) {
        const tr = re[i]!;
        re[i] = re[j]!;
        re[j] = tr;
        const ti = im[i]!;
        im[i] = im[j]!;
        im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = this.cos[t]!;
          const wi = this.sin[t]!;
          const a = i + k;
          const b = a + half;
          const xr = re[b]! * wr - im[b]! * wi;
          const xi = re[b]! * wi + im[b]! * wr;
          re[b] = re[a]! - xr;
          im[b] = im[a]! - xi;
          re[a]! += xr;
          im[a]! += xi;
        }
      }
    }
  }
}

/** Reusable extractor (precomputed window, FFT tables and mel bank). */
export class FbankExtractor {
  private readonly fft = new Fft(FBANK_FFT_SIZE);
  private readonly window = new Float64Array(FBANK_FRAME_LENGTH);
  private readonly bank = melFilterbank();
  private readonly re = new Float64Array(FBANK_FFT_SIZE);
  private readonly im = new Float64Array(FBANK_FFT_SIZE);
  private readonly frame = new Float64Array(FBANK_FRAME_LENGTH);

  constructor() {
    for (let i = 0; i < FBANK_FRAME_LENGTH; i++) {
      this.window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FBANK_FRAME_LENGTH - 1));
    }
  }

  /** `pcm` is float audio in [-1, 1] at 16 kHz. Returns `frames × 80` row-major log-mel energies. */
  compute(pcm: Float32Array, opts: FbankOptions = {}): Fbank {
    const frames = fbankFrameCount(pcm.length);
    const data = new Float32Array(frames * FBANK_BINS);
    const { fft, window, bank, re, im, frame } = this;
    for (let f = 0; f < frames; f++) {
      const off = f * FBANK_FRAME_SHIFT;
      let mean = 0;
      for (let i = 0; i < FBANK_FRAME_LENGTH; i++) {
        const v = pcm[off + i]! * WAVEFORM_SCALE;
        frame[i] = v;
        mean += v;
      }
      mean /= FBANK_FRAME_LENGTH;
      for (let i = 0; i < FBANK_FRAME_LENGTH; i++) frame[i]! -= mean;
      // pre-emphasis, Kaldi style: the first sample is differenced against itself
      for (let i = FBANK_FRAME_LENGTH - 1; i > 0; i--) frame[i]! -= FBANK_PREEMPH * frame[i - 1]!;
      frame[0]! -= FBANK_PREEMPH * frame[0]!;
      for (let i = 0; i < FBANK_FRAME_LENGTH; i++) re[i] = frame[i]! * window[i]!;
      re.fill(0, FBANK_FRAME_LENGTH);
      im.fill(0);
      fft.transform(re, im);
      const row = f * FBANK_BINS;
      for (let b = 0; b < FBANK_BINS; b++) {
        const { start, weights } = bank[b]!;
        let e = 0;
        for (let k = 0; k < weights.length; k++) {
          const i = start + k;
          e += weights[k]! * (re[i]! * re[i]! + im[i]! * im[i]!);
        }
        data[row + b] = Math.log(Math.max(e, FBANK_EPSILON));
      }
    }
    if ((opts.cmn ?? true) && frames > 0) {
      for (let b = 0; b < FBANK_BINS; b++) {
        let m = 0;
        for (let f = 0; f < frames; f++) m += data[f * FBANK_BINS + b]!;
        m /= frames;
        for (let f = 0; f < frames; f++) data[f * FBANK_BINS + b]! -= m;
      }
    }
    return { data, frames, bins: FBANK_BINS };
  }
}

let shared: FbankExtractor | undefined;

/** Convenience wrapper around a lazily created shared {@link FbankExtractor}. */
export function computeFbank(pcm: Float32Array, opts?: FbankOptions): Fbank {
  shared ??= new FbankExtractor();
  return shared.compute(pcm, opts);
}

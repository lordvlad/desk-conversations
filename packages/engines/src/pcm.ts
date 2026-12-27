/** PCM helpers shared by the cloud adapters. All app audio is mono Float32 at 16 kHz (`@dc/audio`). */

/** Float32 [-1, 1] → little-endian signed 16-bit samples (clipped, symmetric rounding). */
export function floatToPcm16(frame: Float32Array): Int16Array {
  const out = new Int16Array(frame.length);
  for (let i = 0; i < frame.length; i++) {
    const v = Math.max(-1, Math.min(1, frame[i]!));
    out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  return out;
}

/** Bytes of an `Int16Array` in little-endian order (the wire format of every provider here), on any host endianness. */
export function pcm16Bytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
  return out;
}

const B64_CHUNK = 0x8000;

/** Standard base64 of `bytes` (works in browsers and Bun; chunked to keep `String.fromCharCode` arguments bounded). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + B64_CHUNK)));
  }
  return btoa(bin);
}

/**
 * Streaming linear-interpolation resampler (mono Float32). Used 16 kHz → 24 kHz for OpenAI Realtime, which only
 * accepts 24 kHz PCM. Upsampling needs no anti-alias filter. Output is continuous across `process` calls and uses
 * exact integer positions (no accumulated floating-point drift over hours of audio).
 */
export class LinearResampler {
  /** output samples produced so far */
  private outIndex = 0;
  /** input samples consumed before the current chunk */
  private consumed = 0;
  private last = 0;

  constructor(
    private readonly inRate: number,
    private readonly outRate: number,
  ) {}

  process(input: Float32Array): Float32Array {
    if (input.length === 0) return new Float32Array(0);
    const out: number[] = [];
    const end = this.consumed + input.length;
    for (;;) {
      const num = this.outIndex * this.inRate; // position in input samples = num / outRate
      const i = Math.floor(num / this.outRate);
      if (i >= end) break;
      const frac = (num % this.outRate) / this.outRate;
      const a = i === 0 ? 0 : i - 1 < this.consumed ? this.last : input[i - 1 - this.consumed]!;
      const b = input[i - this.consumed]!;
      out.push(a + (b - a) * frac);
      this.outIndex++;
    }
    this.consumed = end;
    this.last = input[input.length - 1]!;
    return Float32Array.from(out);
  }

  reset(): void {
    this.outIndex = 0;
    this.consumed = 0;
    this.last = 0;
  }
}

import { describe, expect, test } from 'bun:test';
import { createYamnetInference, type OrtModule } from './inference';
import { rms, WindowAssembler, type AudioWindow } from './windows';

const ramp = (n: number, from = 0): Float32Array => Float32Array.from({ length: n }, (_, i) => from + i);

describe('WindowAssembler', () => {
  test('emits the first window after 15 600 samples, then one per 7 800, whatever the frame size', () => {
    for (const frame of [320, 1000, 15600]) {
      const wins: AudioWindow[] = [];
      const asm = new WindowAssembler((w) => wins.push(w));
      const total = 15600 + 3 * 7800;
      for (let i = 0; i < total; i += frame) asm.push(ramp(Math.min(frame, total - i), i));
      expect(wins.map((w) => w.endSample)).toEqual([15600, 23400, 31200, 39000]);
    }
  });

  test('windows contain the right, overlapping samples', () => {
    const wins: AudioWindow[] = [];
    const asm = new WindowAssembler((w) => wins.push(w));
    asm.push(ramp(23400));
    expect(wins).toHaveLength(2);
    expect(wins[0]?.samples[0]).toBe(0);
    expect(wins[0]?.samples[15599]).toBe(15599);
    expect(wins[1]?.samples[0]).toBe(7800);
    expect(wins[1]?.samples[15599]).toBe(23399);
  });

  test('rms of each window and reset', () => {
    const wins: AudioWindow[] = [];
    const asm = new WindowAssembler((w) => wins.push(w));
    asm.push(new Float32Array(15600).fill(0.5));
    expect(wins[0]?.rms).toBeCloseTo(0.5, 6);
    asm.reset();
    asm.push(new Float32Array(15599));
    expect(wins).toHaveLength(1);
    expect(rms(new Float32Array(0))).toBe(0);
  });
});

describe('createYamnetInference', () => {
  const fakeOrt = (data: number[]): OrtModule => ({
    InferenceSession: {
      create: async () => ({ inputNames: ['waveform'], run: async () => ({ scores: { data: Float32Array.from(data) } }) }),
    },
    Tensor: class {
      constructor(public type: string, public data: Float32Array, public dims: number[]) {}
    } as unknown as OrtModule['Tensor'],
  });

  test('returns the scores output and validates input and output sizes', async () => {
    const inf = await createYamnetInference(fakeOrt(new Array(521).fill(0.25)), new Uint8Array(1));
    const out = await inf.run(new Float32Array(15600));
    expect(out).toHaveLength(521);
    expect(out[7]).toBeCloseTo(0.25, 6);
    await expect(inf.run(new Float32Array(100))).rejects.toThrow('15600');
    const bad = await createYamnetInference(fakeOrt([1, 2, 3]), new Uint8Array(1));
    await expect(bad.run(new Float32Array(15600))).rejects.toThrow('unexpected');
  });
});

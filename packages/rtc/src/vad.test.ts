import { describe, expect, test } from 'bun:test';
import { EnergyVadCore, VAD_FRAME_SAMPLES } from './vad';

const tone = (n: number, amp: number, f = 220) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / 16000));
const noise = (n: number, amp: number) => Float32Array.from({ length: n }, () => (Math.random() * 2 - 1) * amp);
const frames = (core: EnergyVadCore, samples: Float32Array) => core.push(samples);

describe('energy VAD', () => {
  test('emits 30 ms frames regardless of input chunking', () => {
    const a = new EnergyVadCore();
    const b = new EnergyVadCore();
    const sig = tone(VAD_FRAME_SAMPLES * 10, 0.3);
    const whole = a.push(sig);
    const pieces: ReturnType<EnergyVadCore['push']> = [];
    for (let i = 0; i < sig.length; i += 320) pieces.push(...b.push(sig.subarray(i, i + 320)));
    expect(whole).toHaveLength(10);
    expect(pieces.map((f) => [f.t, f.speech])).toEqual(whole.map((f) => [f.t, f.speech]));
    expect(whole[1]!.t).toBeCloseTo(30);
  });

  test('silence and low noise are not speech; a loud tone is, with RMS reported', () => {
    const core = new EnergyVadCore();
    expect(frames(core, noise(VAD_FRAME_SAMPLES * 20, 0.003)).some((f) => f.speech)).toBe(false);
    const loud = frames(core, tone(VAD_FRAME_SAMPLES * 5, 0.4));
    expect(loud.every((f) => f.speech)).toBe(true);
    expect(loud[0]!.rms).toBeCloseTo(0.4 / Math.SQRT2, 2);
    expect(loud[0]!.p).toBeGreaterThan(0.5);
  });

  test('hangover keeps speech on briefly after the signal stops', () => {
    const core = new EnergyVadCore({ hangoverMs: 150 });
    frames(core, tone(VAD_FRAME_SAMPLES * 4, 0.4));
    const after = frames(core, new Float32Array(VAD_FRAME_SAMPLES * 10));
    expect(after.slice(0, 4).every((f) => f.speech)).toBe(true);
    expect(after.slice(5).every((f) => !f.speech)).toBe(true);
  });

  test('absorbs steady background noise into the floor, yet still detects speech over it', () => {
    const core = new EnergyVadCore({ minRms: 0.005 });
    const bg = frames(core, noise(VAD_FRAME_SAMPLES * 600, 0.06)); // rms ≈ 0.035
    expect(bg.slice(-20).some((f) => f.speech)).toBe(false);
    expect(frames(core, tone(VAD_FRAME_SAMPLES * 3, 0.5)).every((f) => f.speech)).toBe(true);
  });

  test('continuous loud speech never raises the floor past the cap (a lecturer is not "absorbed")', () => {
    const core = new EnergyVadCore();
    const out = frames(core, tone(VAD_FRAME_SAMPLES * 3000, 0.3)); // 90 s without a pause
    expect(out.slice(-100).every((f) => f.speech)).toBe(true);
  });
});

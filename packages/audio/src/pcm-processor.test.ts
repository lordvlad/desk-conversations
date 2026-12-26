import { describe, expect, test } from 'bun:test';
import { SharedPcmRing } from './ring';
import { PCM_PROCESSOR_NAME } from './worklet-source';
import { loadWorklet } from './worklet-harness';

const worklet = await loadWorklet();

type Posted = { msg: { type: string; startSample: number; rms: number; peak: number; data?: Float32Array }; transfer?: Transferable[] };

/** Runs 128-sample quanta (stereo) through a processor and returns what it posted. */
function run(
  processor: InstanceType<typeof worklet.PcmProcessor>,
  seconds: number,
  rate: number,
  channels: (i: number) => number[],
): Posted[] {
  const total = Math.floor(seconds * rate);
  for (let at = 0; at + 128 <= total; at += 128) {
    const nch = channels(0).length;
    const input: Float32Array[] = Array.from({ length: nch }, () => new Float32Array(128));
    for (let i = 0; i < 128; i++) channels(at + i).forEach((v, c) => (input[c]![i] = v));
    expect(processor.process([input])).toBe(true);
  }
  return processor.port.messages as Posted[];
}

const tone = (rate: number, freq = 440, amp = 0.5) => (i: number) => {
  const v = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return [v, v];
};

describe('PcmProcessor', () => {
  test('registers under the exported processor name', () => {
    expect(worklet.registered.map((r) => r.name)).toEqual([PCM_PROCESSOR_NAME]);
  });

  test('postMessage mode: 20 ms frames with contiguous startSample, rms/peak and transferred data', () => {
    const p = new worklet.PcmProcessor({ processorOptions: { inputRate: 48000, capacity: 16000 } });
    const msgs = run(p, 1, 48000, tone(48000));
    expect(msgs.length).toBeGreaterThanOrEqual(48);
    msgs.forEach((m, i) => {
      expect(m.msg.type).toBe('frame');
      expect(m.msg.startSample).toBe(i * worklet.FRAME_SAMPLES);
      expect(m.msg.data).toBeInstanceOf(Float32Array);
      expect(m.msg.data!.length).toBe(worklet.FRAME_SAMPLES);
      expect(m.transfer).toEqual([m.msg.data!.buffer]);
    });
    const steady = msgs[20]!.msg;
    expect(steady.rms).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(steady.peak).toBeGreaterThan(0.45);
    expect(steady.peak).toBeLessThanOrEqual(0.5 + 1e-3);
  });

  test('shared mode writes the same samples into the ring and posts data-less ticks', () => {
    const capacity = 16000 * 4;
    const sab = new SharedArrayBuffer(SharedPcmRing.byteLength(capacity));
    const shared = new worklet.PcmProcessor({ processorOptions: { inputRate: 44100, sab, capacity } });
    const copy = new worklet.PcmProcessor({ processorOptions: { inputRate: 44100, capacity } });
    const input = tone(44100, 1500, 0.7);
    const ticks = run(shared, 1, 44100, input);
    const frames = run(copy, 1, 44100, input);
    expect(ticks.length).toBe(frames.length);
    const ring = SharedPcmRing.fromBuffer(sab);
    expect(ring.writeCursor()).toBe(frames.length * worklet.FRAME_SAMPLES);
    ticks.forEach((t, i) => {
      expect('data' in t.msg).toBe(false);
      expect(t.msg.startSample).toBe(frames[i]!.msg.startSample);
      expect(t.msg.rms).toBe(frames[i]!.msg.rms);
      const r = ring.read(t.msg.startSample, worklet.FRAME_SAMPLES);
      expect(r.lost).toBe(0);
      expect(r.data).toEqual(frames[i]!.msg.data!);
    });
  });

  test('stereo is mixed to mono (opposite channels cancel)', () => {
    const p = new worklet.PcmProcessor({ processorOptions: { inputRate: 16000, capacity: 16000 } });
    const msgs = run(p, 0.5, 16000, () => [0.5, -0.5]);
    expect(msgs.length).toBeGreaterThan(10);
    for (const m of msgs) expect(m.msg.peak).toBe(0);
  });

  test('a disconnected input (no channels) keeps the clock running with silence', () => {
    const p = new worklet.PcmProcessor({ processorOptions: { inputRate: 16000, capacity: 16000 } });
    for (let i = 0; i < 125; i++) p.process([[]]); // 1 s of quanta at 16 kHz
    const msgs = p.port.messages as Posted[];
    expect(msgs.length).toBe(50);
    expect(msgs.at(-1)!.msg.startSample).toBe(49 * worklet.FRAME_SAMPLES);
    expect(msgs.every((m) => m.msg.rms === 0)).toBe(true);
  });
});

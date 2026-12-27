import { describe, expect, test } from 'bun:test';
import { SileroVadStream, VAD_CONTEXT_SAMPLES, VAD_FRAME_SAMPLES, VAD_STATE_SIZE, type VadRun } from './silero';

const frame = (start: number): Float32Array => Float32Array.from({ length: VAD_FRAME_SAMPLES }, (_, i) => start + i);

/** fake model: p = tail of the input, state = previous state[0] + 1 (a counter), records what it was called with */
function fakeModel() {
  const calls: { input: Float32Array; state: Float32Array }[] = [];
  const run: VadRun = async (input, state) => {
    calls.push({ input: input.slice(), state: state.slice() });
    for (let i = 0; i < (calls.length % 2 === 0 ? 5 : 0); i++) await Promise.resolve(); // uneven latency must not reorder
    const next = new Float32Array(VAD_STATE_SIZE).fill(state[0]! + 1);
    return { p: input[input.length - 1]! / 1e6, state: next };
  };
  return { calls, run };
}

describe('SileroVadStream', () => {
  test('input = 64 context samples (zeros first, then the tail of the previous frame) + the 512 new samples', async () => {
    const { calls, run } = fakeModel();
    const s = new SileroVadStream(run);
    await s.process(frame(1000));
    await s.process(frame(5000));
    expect(calls[0]!.input.length).toBe(VAD_CONTEXT_SAMPLES + VAD_FRAME_SAMPLES);
    expect([...calls[0]!.input.subarray(0, VAD_CONTEXT_SAMPLES)].every((v) => v === 0)).toBe(true);
    expect(calls[0]!.input[VAD_CONTEXT_SAMPLES]).toBe(1000);
    expect(calls[1]!.input[0]).toBe(1000 + VAD_FRAME_SAMPLES - VAD_CONTEXT_SAMPLES);
    expect(calls[1]!.input[VAD_CONTEXT_SAMPLES - 1]).toBe(1000 + VAD_FRAME_SAMPLES - 1);
    expect(calls[1]!.input[VAD_CONTEXT_SAMPLES]).toBe(5000);
  });

  test('LSTM state is carried frame to frame', async () => {
    const { calls, run } = fakeModel();
    const s = new SileroVadStream(run);
    for (let i = 0; i < 4; i++) await s.process(frame(i));
    expect(calls.map((c) => c.state[0])).toEqual([0, 1, 2, 3]);
  });

  test('returns the probability of the model', async () => {
    const s = new SileroVadStream(fakeModel().run);
    expect(await s.process(frame(500000))).toBeCloseTo((500000 + VAD_FRAME_SAMPLES - 1) / 1e6, 5);
  });

  test('streams sharing one model keep independent state and context', async () => {
    const { calls, run } = fakeModel();
    const a = new SileroVadStream(run);
    const b = new SileroVadStream(run);
    await a.process(frame(100));
    await a.process(frame(200));
    await b.process(frame(300));
    expect(calls[2]!.state[0]).toBe(0);
    expect([...calls[2]!.input.subarray(0, VAD_CONTEXT_SAMPLES)].every((v) => v === 0)).toBe(true);
    await a.process(frame(400));
    expect(calls[3]!.state[0]).toBe(2);
  });

  test('concurrent process() calls are executed in submission order', async () => {
    const { calls, run } = fakeModel();
    const s = new SileroVadStream(run);
    const ps = [s.process(frame(1)), s.process(frame(2)), s.process(frame(3)), s.process(frame(4))];
    await Promise.all(ps);
    expect(calls.map((c) => c.input[VAD_CONTEXT_SAMPLES])).toEqual([1, 2, 3, 4]);
    expect(calls.map((c) => c.state[0])).toEqual([0, 1, 2, 3]);
  });

  test('reset() forgets state and context', async () => {
    const { calls, run } = fakeModel();
    const s = new SileroVadStream(run);
    await s.process(frame(1));
    await s.process(frame(2));
    s.reset();
    await s.process(frame(3));
    expect(calls[2]!.state[0]).toBe(0);
    expect(calls[2]!.input[0]).toBe(0);
  });

  test('rejects frames of the wrong size and closed streams', async () => {
    const s = new SileroVadStream(fakeModel().run);
    await expect(s.process(new Float32Array(320))).rejects.toBeInstanceOf(RangeError);
    s.close();
    await expect(s.process(frame(0))).rejects.toThrow('closed');
  });
});

import type { VadStream } from './types';

/** Silero VAD v5 at 16 kHz: 512-sample frames (32 ms), each call also sees the previous 64 samples. */
export const VAD_FRAME_SAMPLES = 512;
export const VAD_CONTEXT_SAMPLES = 64;
export const VAD_FRAME_MS = 32;
/** LSTM state is `[2, 1, 128]` floats per stream */
export const VAD_STATE_SIZE = 2 * 128;

/**
 * One model call: `input` = 64 context + 512 fresh samples (576, a fresh array the callee may keep or transfer),
 * `state` = current LSTM state (256 floats, must not be mutated). Resolves with the speech probability and the next
 * state.
 */
export type VadRun = (
  input: Float32Array,
  state: Float32Array,
) => Promise<{ p: number; state: Float32Array }> | { p: number; state: Float32Array };

/**
 * Stateful Silero stream over an injected model call. One model session can serve many streams: every stream owns
 * its context and LSTM state, `run` is shared. `process` calls are serialised internally.
 */
export class SileroVadStream implements VadStream {
  private state: Float32Array = new Float32Array(VAD_STATE_SIZE);
  private readonly context: Float32Array = new Float32Array(VAD_CONTEXT_SAMPLES);
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly run: VadRun) {}

  process(frame: Float32Array): Promise<number> {
    if (frame.length !== VAD_FRAME_SAMPLES) {
      return Promise.reject(new RangeError(`Silero frames are ${VAD_FRAME_SAMPLES} samples, got ${frame.length}`));
    }
    const step = this.tail.then(() => this.step(frame));
    this.tail = step.catch(() => undefined);
    return step;
  }

  private async step(frame: Float32Array): Promise<number> {
    if (this.closed) throw new Error('VAD stream closed');
    const input = new Float32Array(VAD_CONTEXT_SAMPLES + VAD_FRAME_SAMPLES);
    input.set(this.context, 0);
    input.set(frame, VAD_CONTEXT_SAMPLES);
    this.context.set(frame.subarray(VAD_FRAME_SAMPLES - VAD_CONTEXT_SAMPLES));
    const out = await this.run(input, this.state);
    this.state = out.state;
    return out.p;
  }

  /** forget context and LSTM state (new audio stream) */
  reset(): void {
    this.state = new Float32Array(VAD_STATE_SIZE);
    this.context.fill(0);
  }

  close(): void {
    this.closed = true;
  }
}

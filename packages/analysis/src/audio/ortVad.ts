import type * as OrtApi from 'onnxruntime-web';
import { SileroVadStream, VAD_CONTEXT_SAMPLES, VAD_FRAME_SAMPLES, VAD_STATE_SIZE, type VadRun } from './silero';

/**
 * The onnxruntime-web module, injected by the caller: Bun scripts pass the node build (`onnxruntime-web`), the VAD
 * worker passes the wasm-only browser build (`onnxruntime-web/wasm`). This file only needs the types.
 */
export type OrtRuntime = typeof OrtApi;

export type OrtVadOptions = {
  /** ORT execution providers (default `['wasm']`; Silero is far too small to benefit from WebGPU) */
  executionProviders?: string[];
};

/**
 * ORT-backed Silero VAD v5: ONE inference session, any number of independent streams (one LSTM state each).
 * Model calls of all streams are serialised (an ORT session must not run concurrently).
 */
export class OrtVad {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly sr: OrtApi.Tensor;

  private constructor(
    private readonly ort: OrtRuntime,
    private readonly session: OrtApi.InferenceSession,
  ) {
    this.sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
  }

  static async create(ort: OrtRuntime, model: Uint8Array, opts: OrtVadOptions = {}): Promise<OrtVad> {
    const session = await ort.InferenceSession.create(model, {
      executionProviders: opts.executionProviders ?? ['wasm'],
      graphOptimizationLevel: 'all',
    });
    return new OrtVad(ort, session);
  }

  createStream(): SileroVadStream {
    return new SileroVadStream((input, state) => this.run(input, state));
  }

  private readonly run: VadRun = (input, state) => {
    const result = this.tail.then(() => this.infer(input, state));
    this.tail = result.catch(() => undefined);
    return result;
  };

  private async infer(input: Float32Array, state: Float32Array): Promise<{ p: number; state: Float32Array }> {
    if (input.length !== VAD_CONTEXT_SAMPLES + VAD_FRAME_SAMPLES || state.length !== VAD_STATE_SIZE) {
      throw new RangeError('unexpected Silero input/state size');
    }
    const { Tensor } = this.ort;
    const out = await this.session.run({
      input: new Tensor('float32', input, [1, input.length]),
      state: new Tensor('float32', state, [2, 1, 128]),
      sr: this.sr,
    });
    const p = (out.output!.data as Float32Array)[0]!;
    return { p, state: (out.stateN!.data as Float32Array).slice() };
  }

  async close(): Promise<void> {
    await this.tail;
    await this.session.release();
  }
}

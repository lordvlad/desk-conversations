import type * as OrtApi from 'onnxruntime-web';
import { normalized } from '../vec';
import { computeFbank, FBANK_BINS, FBANK_FRAME_LENGTH, FBANK_SAMPLE_RATE } from './fbank';
import type { OrtRuntime } from './ortVad';
import type { Embedder, EmbedderVariant } from './types';

/** shortest audio the embedder accepts (one Kaldi frame) */
export const MIN_EMBED_SAMPLES = FBANK_FRAME_LENGTH;

export type OrtEmbedderOptions = {
  variant: EmbedderVariant;
  /**
   * Candidate execution providers, tried in order (each alone, the always-present CPU/wasm kernels cover unsupported
   * ops); the first that creates a session and survives a warm-up inference wins. Default: fp32 → `['webgpu','wasm']`,
   * int8 → `['wasm']` (the quantised ops have no WebGPU kernels).
   */
  executionProviders?: string[];
};

/** WeSpeaker ResNet34-LM over ONNX Runtime: fbank → `input_features [1,T,80]` → 256-d L2-normalised embedding. */
export class OrtEmbedder implements Embedder {
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly ort: OrtRuntime,
    private session: OrtApi.InferenceSession,
    readonly dim: number,
    /** the execution provider that is actually running ('webgpu' | 'wasm') */
    readonly provider: string,
  ) {}

  static async create(ort: OrtRuntime, model: Uint8Array, opts: OrtEmbedderOptions): Promise<OrtEmbedder> {
    const candidates = opts.executionProviders ?? (opts.variant === 'int8' ? ['wasm'] : ['webgpu', 'wasm']);
    let lastError: unknown;
    for (const ep of candidates) {
      let session: OrtApi.InferenceSession | undefined;
      try {
        session = await ort.InferenceSession.create(model, { executionProviders: [ep], graphOptimizationLevel: 'all' });
        const probe = await runModel(ort, session, warmUpAudio());
        return new OrtEmbedder(ort, session, probe.length, ep);
      } catch (e) {
        lastError = e;
        await session?.release().catch(() => undefined);
      }
    }
    throw new Error(`no execution provider could run the embedder (${candidates.join(', ')}): ${String(lastError)}`);
  }

  embed(pcm: Float32Array): Promise<Float32Array> {
    if (pcm.length < MIN_EMBED_SAMPLES) {
      return Promise.reject(new RangeError(`embedding needs ≥ ${MIN_EMBED_SAMPLES} samples, got ${pcm.length}`));
    }
    const run = this.tail.then(() => runModel(this.ort, this.session, pcm));
    this.tail = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    await this.tail;
    await this.session.release();
  }
}

/** a second of deterministic pseudo-voiced noise, enough to execute every kernel once */
function warmUpAudio(): Float32Array {
  const n = FBANK_SAMPLE_RATE;
  const pcm = new Float32Array(n);
  let seed = 12345;
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    pcm[i] = 0.1 * Math.sin((2 * Math.PI * 140 * i) / n) + 0.02 * ((seed / 0xffffffff) * 2 - 1);
  }
  return pcm;
}

async function runModel(ort: OrtRuntime, session: OrtApi.InferenceSession, pcm: Float32Array): Promise<Float32Array> {
  const fb = computeFbank(pcm);
  const out = await session.run({ input_features: new ort.Tensor('float32', fb.data, [1, fb.frames, FBANK_BINS]) });
  const tensor = out.last_hidden_state ?? Object.values(out)[0];
  if (!tensor) throw new Error('embedder returned no output');
  return pool(tensor.data as Float32Array, tensor.dims);
}

/** `[1, D]` → as is; `[1, T, D]` (frame-level) → mean over T; always L2-normalised. */
function pool(data: Float32Array, dims: readonly number[]): Float32Array {
  const dim = dims[dims.length - 1] ?? 0;
  if (dim === 0 || dims[0] !== 1 || dims.length > 3) throw new Error(`unexpected embedder output shape [${dims.join(',')}]`);
  let vec: Float32Array;
  if (dims.length === 3) {
    const frames = dims[1]!;
    vec = new Float32Array(dim);
    for (let t = 0; t < frames; t++) for (let d = 0; d < dim; d++) vec[d]! += data[t * dim + d]! / frames;
  } else {
    vec = data.slice(0, dim);
  }
  const unit = normalized(vec);
  for (const v of unit) if (!Number.isFinite(v)) throw new Error('embedder produced non-finite values');
  return unit;
}

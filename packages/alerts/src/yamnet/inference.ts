import { YAMNET_NUM_CLASSES, YAMNET_WINDOW_SAMPLES } from './constants';

/** The slice of onnxruntime-web the runner needs (so tooling can pass either the web or node build). */
export type OrtModule = {
  InferenceSession: {
    create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSession>;
  };
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown;
};
export type OrtSession = {
  inputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> | Float32Array }>>;
};

export type YamnetInference = {
  /** class scores (521 sigmoid values) for exactly 15 600 samples in [-1, 1] */
  run(window: Float32Array): Promise<Float32Array>;
};

export async function createYamnetInference(ort: OrtModule, model: Uint8Array): Promise<YamnetInference> {
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  const input = session.inputNames[0];
  if (!input) throw new Error('YAMNet model has no input');
  return {
    async run(window) {
      if (window.length !== YAMNET_WINDOW_SAMPLES) throw new Error(`YAMNet window must be ${YAMNET_WINDOW_SAMPLES} samples`);
      const out = await session.run({ [input]: new ort.Tensor('float32', window, [YAMNET_WINDOW_SAMPLES]) });
      const scores = out.scores?.data;
      if (!scores || scores.length !== YAMNET_NUM_CLASSES) throw new Error('unexpected YAMNet output');
      return Float32Array.from(scores as ArrayLike<number>);
    },
  };
}

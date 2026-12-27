/**
 * Silero VAD worker: ONE ORT session (wasm only, single thread: the model is ~2 MB and runs in ~0.3 ms per frame),
 * any number of independent streams. Bundled standalone to `workers/dc-vad.worker.js` by the build scripts; the ORT
 * wasm/mjs files come from `workers/ort/` through the model cache.
 */
import * as ort from 'onnxruntime-web/wasm';
import { OrtVad } from './ortVad';
import { loadOrtRuntime } from './ortRuntime';
import { createVadWorkerHandler, type VadRequest, type VadResponse } from './workerProtocol';

type WorkerScope = {
  postMessage(message: unknown, options?: { transfer: Transferable[] }): void;
  onmessage: ((e: MessageEvent<VadRequest>) => void) | null;
};
const scope = self as unknown as WorkerScope;

const handle = createVadWorkerHandler(
  async (model, baseUri) => {
    const runtime = await loadOrtRuntime('wasm', baseUri);
    ort.env.wasm.wasmPaths = runtime.urls;
    ort.env.wasm.numThreads = 1;
    const vad = await OrtVad.create(ort, model).finally(() => runtime.dispose());
    return { createStream: () => vad.createStream(), close: () => vad.close() };
  },
  (message: VadResponse, transfer) => scope.postMessage(message, transfer ? { transfer } : undefined),
);

scope.onmessage = (e) => void handle(e.data);

/**
 * Speaker-embedder worker (WeSpeaker ResNet34-LM): ORT with WebGPU → wasm fallback (fp32) or wasm (int8). One
 * instance serves every audio source (runs are serialised). Bundled standalone to `workers/dc-embedder.worker.js` by
 * the build scripts; the ORT wasm/mjs files come from `workers/ort/` through the model cache.
 */
import * as ort from 'onnxruntime-web';
import { OrtEmbedder } from './ortEmbedder';
import { loadOrtRuntime } from './ortRuntime';
import { createEmbedderWorkerHandler, type EmbedderRequest, type EmbedderResponse } from './workerProtocol';

type WorkerScope = {
  postMessage(message: unknown, options?: { transfer: Transferable[] }): void;
  onmessage: ((e: MessageEvent<EmbedderRequest>) => void) | null;
  crossOriginIsolated?: boolean;
  navigator: { hardwareConcurrency?: number };
};
const scope = self as unknown as WorkerScope;

/** wasm threads need SharedArrayBuffer (cross-origin isolation); leave cores for the UI and the VAD */
function wasmThreads(): number {
  if (!scope.crossOriginIsolated) return 1;
  const cores = scope.navigator.hardwareConcurrency ?? 2;
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

const handle = createEmbedderWorkerHandler(
  async (model, variant, baseUri) => {
    const runtime = await loadOrtRuntime('jsep', baseUri);
    ort.env.wasm.wasmPaths = runtime.urls;
    ort.env.wasm.numThreads = wasmThreads();
    return OrtEmbedder.create(ort, model, { variant }).finally(() => runtime.dispose());
  },
  (message: EmbedderResponse, transfer) => scope.postMessage(message, transfer ? { transfer } : undefined),
);

scope.onmessage = (e) => void handle(e.data);

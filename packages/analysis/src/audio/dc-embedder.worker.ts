/**
 * Speaker-embedder worker (WeSpeaker ResNet34-LM): ORT with WebGPU → wasm fallback (fp32) or wasm (int8). One
 * instance serves every audio source (runs are serialised). Bundled standalone to `workers/dc-embedder.worker.js` by
 * the build scripts; the ORT wasm/mjs files are served from `workers/ort/`.
 */
import * as ort from 'onnxruntime-web';
import { OrtEmbedder } from './ortEmbedder';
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
  (model, variant, baseUri) => {
    ort.env.wasm.wasmPaths = new URL('workers/ort/', baseUri).href;
    ort.env.wasm.numThreads = wasmThreads();
    return OrtEmbedder.create(ort, model, { variant });
  },
  (message: EmbedderResponse, transfer) => scope.postMessage(message, transfer ? { transfer } : undefined),
);

scope.onmessage = (e) => void handle(e.data);

/// <reference lib="webworker" />
/**
 * YAMNet inference worker. Downloads (or reads from the Cache API) the pinned model and the onnxruntime-web WASM
 * runtime, verifies their SHA-256, and answers `window` messages with the 521 class scores. Bundled standalone to
 * `workers/yamnet.worker.js` by scripts/build.ts / the dev server.
 */
import * as ort from 'onnxruntime-web/wasm';
import { fetchModel } from '@dc/core';
import { YAMNET_MODEL } from './constants';
import { createYamnetInference, type OrtModule, type YamnetInference } from './inference';
import { ORT_ASSET_FILES, ortAssetSpec } from './ortAssets';
import type { YamnetWorkerIn, YamnetWorkerOut } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: YamnetWorkerOut, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);

let inference: YamnetInference | undefined;
let chain: Promise<void> = Promise.resolve();

async function init(ortBase: string): Promise<void> {
  const urls: Record<string, string> = {};
  const blobs: string[] = [];
  try {
    for (const file of ORT_ASSET_FILES) {
      const bytes = await fetchModel(ortAssetSpec(file, ortBase), {
        onProgress: (loaded, total) => post({ type: 'progress', phase: 'runtime', loaded, total }),
      });
      const type = file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
      blobs.push(url);
      urls[file.endsWith('.wasm') ? 'wasm' : 'mjs'] = url;
    }
    ort.env.wasm.numThreads = 1; // 2 inferences/s per source: a single thread is plenty and avoids needing SAB threads
    ort.env.wasm.proxy = false; // already off the main thread
    ort.env.wasm.wasmPaths = { mjs: urls.mjs, wasm: urls.wasm } as never;
    const model = await fetchModel(YAMNET_MODEL, {
      onProgress: (loaded, total) => post({ type: 'progress', phase: 'model', loaded, total }),
    });
    inference = await createYamnetInference(ort as unknown as OrtModule, model);
    post({ type: 'ready' });
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  } finally {
    // the runtime has been instantiated (or failed); the blobs are no longer needed
    setTimeout(() => blobs.forEach((u) => URL.revokeObjectURL(u)), 10_000);
  }
}

ctx.onmessage = (ev: MessageEvent<YamnetWorkerIn>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    void init(msg.ortBase);
  } else if (msg.type === 'window') {
    // strictly sequential: results arrive in window order
    chain = chain.then(async () => {
      if (!inference) return post({ type: 'error', message: 'YAMNet is not ready', id: msg.id });
      try {
        const scores = await inference.run(msg.samples);
        post({ type: 'scores', id: msg.id, scores }, [scores.buffer]);
      } catch (e) {
        post({ type: 'error', message: e instanceof Error ? e.message : String(e), id: msg.id });
      }
    });
  }
};

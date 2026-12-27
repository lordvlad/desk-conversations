/**
 * Dedicated worker that hosts ONE transformers.js speech pipeline (Moonshine or Whisper) for ONE pack variant.
 * Bundled standalone to `workers/whisper-local.worker.js` (see scripts/lib/shell.ts) and created by `./recognizer.ts`.
 *
 * It never touches the network: weights, tokenizer and the ONNX Runtime WASM all come from the hash-verified entries
 * the model manager stored in the Cache API; anything missing fails the load with `not-installed`.
 */
import { MODEL_CACHE_NAME } from '@dc/core';
import { env, pipeline } from '@huggingface/transformers';
import { ORT_WASM_PATHS, pinnedRevision, runtimeResources, variantResources } from './manifest';
import { getPack, type LocalDevice, type PackId } from './packs';
import type { WorkerRequest, WorkerResponse } from './protocol';

type Transcriber = (audio: Float32Array, options: Record<string, unknown>) => Promise<unknown>;

const ctx = self as unknown as {
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  crossOriginIsolated?: boolean;
};

const send = (msg: WorkerResponse): void => ctx.postMessage(msg);

class NotInstalled extends Error {}

let transcriber: Transcriber | undefined;
let loadedPack: PackId | undefined;
let loadedDevice: LocalDevice | undefined;
/** requests are processed strictly one after another (a single ONNX session pair per worker) */
let chain: Promise<void> = Promise.resolve();

async function load(msg: Extract<WorkerRequest, { type: 'load' }>): Promise<void> {
  const t0 = performance.now();
  const spec = getPack(msg.pack);
  const variant = spec?.variants[msg.device];
  if (!spec || !variant) throw new Error(`no ${msg.device} variant of ${msg.pack}`);

  const cache = await caches.open(MODEL_CACHE_NAME);
  const byUrl = new Map<string, string>();
  const revision = pinnedRevision(msg.pack);
  for (const r of [...variantResources({ pack: msg.pack, device: msg.device }), ...runtimeResources()]) {
    byUrl.set(r.url, r.key);
    // `pipeline()` looks up the file list of `main` before it honours `revision`; the cache only ever holds the
    // pinned commit, so `main` is answered with exactly those bytes (never a moving target)
    byUrl.set(r.url.replace(`/resolve/${revision}/`, '/resolve/main/'), r.key);
  }
  for (const key of new Set(byUrl.values())) {
    if (!(await cache.match(key))) throw new NotInstalled(`${key} is not in the model cache`);
  }

  env.allowLocalModels = false;
  // the library refuses to start with both disabled; "remote" files are served from the custom cache, and `env.fetch`
  // below turns every cache miss into an error instead of a request
  env.allowRemoteModels = true;
  env.useBrowserCache = false;
  env.useCustomCache = true;
  env.customCache = {
    async match(request: string) {
      const key = byUrl.get(request);
      return key ? ((await cache.match(key)) ?? undefined) : undefined;
    },
    async put() {
      // nothing is ever written by the library: the model manager owns the cache
    },
  };
  // everything the engine needs is in the cache; whatever it asks for beyond that (optional files such as
  // `added_tokens.json`) simply does not exist — there is never a network fallback
  env.fetch = (input) => {
    console.debug('[whisper-local] not in the model cache:', String(input));
    return Promise.resolve(new Response(null, { status: 404, statusText: 'not in the offline model cache' }));
  };

  const wasm = env.backends.onnx.wasm;
  if (!wasm) throw new Error('onnxruntime-web WASM backend missing');
  wasm.wasmPaths = { ...ORT_WASM_PATHS };
  wasm.numThreads = ctx.crossOriginIsolated ? Math.max(1, msg.threads) : 1;
  wasm.proxy = false;

  if (msg.device === 'webgpu') {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!gpu || !(await gpu.requestAdapter().catch(() => null))) {
      const e = new Error('WebGPU adapter unavailable');
      e.name = 'NoWebGpu';
      throw e;
    }
  }

  const make = pipeline as unknown as (task: string, model: string, options: Record<string, unknown>) => Promise<Transcriber>;
  transcriber = await make('automatic-speech-recognition', spec.repo, {
    revision,
    device: msg.device,
    dtype: variant,
  });
  loadedPack = msg.pack;
  loadedDevice = msg.device;
  send({ type: 'loaded', id: msg.id, device: msg.device, loadMs: Math.round(performance.now() - t0), threads: wasm.numThreads ?? 1 });
}

type RawChunk = { text: string; timestamp: [number, number | null] };

async function transcribe(msg: Extract<WorkerRequest, { type: 'transcribe' }>): Promise<void> {
  if (!transcriber || !loadedPack) throw new Error('model not loaded');
  const spec = getPack(loadedPack)!;
  const seconds = msg.audio.length / 16000;
  const options: Record<string, unknown> = { max_new_tokens: Math.ceil(seconds * 6) + 8 };
  const wantWords = msg.words && spec.wordTimestamps && loadedDevice !== undefined;
  if (spec.family === 'whisper') {
    options.language = msg.language;
    options.task = 'transcribe';
    options.return_timestamps = wantWords ? 'word' : false;
  }
  const t0 = performance.now();
  const out = (await transcriber(msg.audio, options)) as { text?: string; chunks?: RawChunk[] } | { text?: string; chunks?: RawChunk[] }[];
  const r = Array.isArray(out) ? out[0] : out;
  const chunks = wantWords
    ? (r?.chunks ?? []).map((c) => ({ text: c.text, t0: c.timestamp[0], t1: c.timestamp[1] ?? c.timestamp[0] }))
    : undefined;
  send({ type: 'result', id: msg.id, text: (r?.text ?? '').trim(), chunks, decodeMs: Math.round(performance.now() - t0) });
}

ctx.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'dispose') {
    transcriber = undefined;
    self.close();
    return;
  }
  chain = chain.then(async () => {
    try {
      if (msg.type === 'load') await load(msg);
      else await transcribe(msg);
    } catch (e) {
      const err = e as Error;
      const code =
        err instanceof NotInstalled ? 'not-installed' : err.name === 'NoWebGpu' ? 'no-webgpu' : msg.type === 'load' ? 'load-failed' : 'decode-failed';
      send({ type: 'error', id: msg.id, code, message: err?.message ?? String(e) });
    }
  });
};

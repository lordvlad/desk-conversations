import { fetchModel, type ModelSpec } from '@dc/core';

/**
 * onnxruntime-web runtime files the analysis workers load from `workers/ort/` (copied there by scripts/build.ts and
 * served by the dev server; too large for the service-worker precache). They go through the model cache with these
 * pinned digests, so speaker recognition also starts offline after the first online run.
 * `ortRuntime.test.ts` fails when the installed onnxruntime-web no longer matches the pins: update both together.
 */
export const ORT_VERSION = '1.31.1';

export type OrtFlavor = 'wasm' | 'jsep';

const FILES: Record<OrtFlavor, { mjs: string; wasm: string }> = {
  wasm: { mjs: 'ort-wasm-simd-threaded.mjs', wasm: 'ort-wasm-simd-threaded.wasm' },
  /** the `onnxruntime-web` default bundle (WebGPU execution provider) */
  jsep: { mjs: 'ort-wasm-simd-threaded.jsep.mjs', wasm: 'ort-wasm-simd-threaded.jsep.wasm' },
};

export const ORT_ASSET_SHA256: Record<string, string> = {
  'ort-wasm-simd-threaded.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
  'ort-wasm-simd-threaded.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
  'ort-wasm-simd-threaded.jsep.mjs': '7838b4b2e77d6f1a739cd0de800e7f18a089328b365e6af4d416a88a94fd7fd3',
  'ort-wasm-simd-threaded.jsep.wasm': '5ab8361783822d02a57d1e97cf2514bceb451a628f2b29ae0d7b6e618201ff8f',
};

/** Model-cache spec of one runtime file next to the worker bundles (`baseUri` = the page's base URI). */
export function ortAssetSpec(file: string, baseUri: string): ModelSpec {
  return {
    id: `ort-${file}`,
    version: ORT_VERSION,
    url: new URL(`workers/ort/${file}`, baseUri).href,
    sha256: ORT_ASSET_SHA256[file]!,
  };
}

export type OrtRuntimeUrls = { urls: { mjs: string; wasm: string }; dispose(): void };

/**
 * Fetches (cache or network) and verifies the runtime files of one flavor and exposes them as blob URLs for
 * `ort.env.wasm.wasmPaths`. `dispose` revokes them once the session exists.
 */
export async function loadOrtRuntime(flavor: OrtFlavor, baseUri: string): Promise<OrtRuntimeUrls> {
  const blobs: string[] = [];
  const urls = { mjs: '', wasm: '' };
  try {
    for (const kind of ['mjs', 'wasm'] as const) {
      const file = FILES[flavor][kind];
      const bytes = await fetchModel(ortAssetSpec(file, baseUri));
      const type = kind === 'wasm' ? 'application/wasm' : 'text/javascript';
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
      blobs.push(url);
      urls[kind] = url;
    }
  } catch (e) {
    for (const u of blobs) URL.revokeObjectURL(u);
    throw e;
  }
  return {
    urls,
    dispose() {
      setTimeout(() => blobs.forEach((u) => URL.revokeObjectURL(u)), 10_000);
    },
  };
}

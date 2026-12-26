import type { ModelSpec } from '@dc/core';

/**
 * onnxruntime-web runtime files the YAMNet worker loads from `workers/ort/` (copied there by scripts/build.ts and the
 * dev server; excluded from the service-worker precache because of their size). They are cached on first use through
 * the model cache, verified against these digests, so the detector also works offline afterwards.
 * `ortAssets.test.ts` fails when the installed onnxruntime-web no longer matches the pins — update both together.
 */
export const ORT_VERSION = '1.31.1';

export const ORT_ASSET_FILES = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'] as const;
export type OrtAssetFile = (typeof ORT_ASSET_FILES)[number];

export const ORT_ASSET_SHA256: Record<OrtAssetFile, string> = {
  'ort-wasm-simd-threaded.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
  'ort-wasm-simd-threaded.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
};

/** Model-cache spec for an ORT runtime file served next to the worker (`baseUrl` ends with `/`). */
export const ortAssetSpec = (file: OrtAssetFile, baseUrl: string): ModelSpec => ({
  id: `ort-${file}`,
  version: ORT_VERSION,
  url: new URL(file, baseUrl).href,
  sha256: ORT_ASSET_SHA256[file],
});

import { fetchModel, type ModelCacheOptions, type ModelSpec } from '@dc/core';
import type { AnalysisProgress, EmbedderChoice, EmbedderVariant } from './types';

/** Silero VAD v5 (MIT), ONNX export of onnx-community, pinned commit. */
export const VAD_MODEL: ModelSpec = {
  id: 'silero-vad',
  version: 'v5-e71cae9',
  url: 'https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx',
  sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
  bytes: 2243022,
};

/** WeSpeaker ResNet34-LM speaker embedder (VoxCeleb, CC-BY-4.0), fp32. */
export const EMBEDDER_FP32_MODEL: ModelSpec = {
  id: 'wespeaker-resnet34-lm',
  version: 'fp32-6a61a18',
  url: 'https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/resolve/6a61a1833ff2583aabeba044f5c8221f00b67ceb/onnx/model.onnx',
  sha256: '3955447b0499dc9e0a4541a895df08b03c69098eba4e56c02b5603e9f7f4fcbb',
  bytes: 26535549,
};

/** Same model, int8-quantised (low-end devices). */
export const EMBEDDER_INT8_MODEL: ModelSpec = {
  id: 'wespeaker-resnet34-lm-int8',
  version: 'int8-6a61a18',
  url: 'https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM/resolve/6a61a1833ff2583aabeba044f5c8221f00b67ceb/onnx/model_int8.onnx',
  sha256: '6416fae0599c33bdaf7188e99695edc5fafde190a102c511c881245a109de4c3',
  bytes: 6685123,
};

/** Pinned model specs for display (names, sizes) and tooling. */
export const ANALYSIS_MODELS = {
  vad: VAD_MODEL,
  embedder: { fp32: EMBEDDER_FP32_MODEL, int8: EMBEDDER_INT8_MODEL },
} as const;

export type DeviceHints = { deviceMemory?: number; hardwareConcurrency?: number };

/** 'auto' → int8 on low-end devices (≤ 4 GB RAM or ≤ 4 cores), else fp32. Unknown hints count as capable. */
export function chooseEmbedderVariant(choice: EmbedderChoice, hints: DeviceHints = deviceHints()): EmbedderVariant {
  if (choice !== 'auto') return choice;
  const lowMemory = hints.deviceMemory !== undefined && hints.deviceMemory <= 4;
  const fewCores = hints.hardwareConcurrency !== undefined && hints.hardwareConcurrency <= 4;
  return lowMemory || fewCores ? 'int8' : 'fp32';
}

type NavigatorLike = { deviceMemory?: number; hardwareConcurrency?: number };

function deviceHints(): DeviceHints {
  // `deviceMemory` is missing from lib.dom and `navigator` is absent under Bun/Node
  const nav: NavigatorLike | undefined = (globalThis as { navigator?: NavigatorLike }).navigator;
  return { deviceMemory: nav?.deviceMemory, hardwareConcurrency: nav?.hardwareConcurrency };
}

export type LoadAnalysisModelsOptions = {
  embedder?: EmbedderChoice;
  /** aggregated over both downloads (cache hits report full size at once) */
  onProgress?: (p: AnalysisProgress) => void;
  signal?: AbortSignal;
  /** injection seam for tests (Cache API / fetch) */
  cache?: Pick<ModelCacheOptions, 'caches' | 'fetchImpl'>;
};

export type LoadedAnalysisModels = { vad: Uint8Array; embedder: Uint8Array; variant: EmbedderVariant };

/** Downloads (or reads from the Cache API) and SHA-256-verifies the VAD and the chosen embedder. */
export async function loadAnalysisModels(opts: LoadAnalysisModelsOptions = {}): Promise<LoadedAnalysisModels> {
  const variant = chooseEmbedderVariant(opts.embedder ?? 'auto');
  const embedderSpec = ANALYSIS_MODELS.embedder[variant];
  const loaded = [0, 0];
  const totals = [VAD_MODEL.bytes ?? 0, embedderSpec.bytes ?? 0];
  const fetchOne = (spec: ModelSpec, i: number): Promise<Uint8Array> =>
    fetchModel(spec, {
      ...opts.cache,
      signal: opts.signal,
      onProgress: (l, t) => {
        loaded[i] = l;
        if (t > 0) totals[i] = t;
        opts.onProgress?.({ loaded: loaded[0]! + loaded[1]!, total: totals[0]! + totals[1]! });
      },
    });
  const [vad, embedder] = await Promise.all([fetchOne(VAD_MODEL, 0), fetchOne(embedderSpec, 1)]);
  return { vad, embedder, variant };
}

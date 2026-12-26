import type { ModelSpec } from '@dc/core';

/** YAMNet analyses 0.975 s windows (15 600 samples at 16 kHz); we slide by half a patch (≈ 0.49 s). */
export const YAMNET_WINDOW_SAMPLES = 15600;
export const YAMNET_HOP_SAMPLES = 7800;
export const YAMNET_NUM_CLASSES = 521;
export const YAMNET_SAMPLE_RATE = 16000;

/**
 * Pinned model: Google's YAMNet (Apache-2.0, `yamnet.h5` sha256 13c33089…2a1744) exported to ONNX by Bragi GmbH with the
 * log-mel front end inside the graph (input `waveform` f32[15600], output `scores` f32[1,521]); max score deviation
 * from TF Hub 6e-6. Revision-pinned URL + SHA-256, fetched on demand into the model cache (never bundled: 16 MB).
 */
export const YAMNET_MODEL: ModelSpec = {
  id: 'yamnet',
  version: 'bragigmbh-7491847',
  url: 'https://huggingface.co/bragigmbh/yamnet-onnx/resolve/7491847842ee104f8639d82e3b3d9df359bd03a9/yamnet_wave15600.onnx',
  sha256: 'eeb6971b50009526c918a324b8816c83b266856830c375cb3181efbce0f727a3',
  bytes: 16061896,
};

/** `yamnet_class_map.csv` of the same revision (class index → AudioSet id, display name); used by tooling only. */
export const YAMNET_CLASS_MAP = {
  url: 'https://huggingface.co/bragigmbh/yamnet-onnx/resolve/7491847842ee104f8639d82e3b3d9df359bd03a9/yamnet_class_map.csv',
  sha256: 'cdf24d193e196d9e95912a2667051ae203e92a2ba09449218ccb40ef787c6df2',
};

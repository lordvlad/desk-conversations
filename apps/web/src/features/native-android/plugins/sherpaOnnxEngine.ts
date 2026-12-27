import type { PluginListenerHandle } from '@capacitor/core';
import { registerPlugin } from '@capacitor/core';

export interface SherpaModelFile {
  /** file name inside the model directory (no path separators) */
  name: string;
  url: string;
  /** lower-case hex SHA-256 of the complete file; a mismatch rejects the download with code `checksum` */
  sha256: string;
  bytes: number;
}

export interface SherpaInstalledModel {
  id: string;
  kind: 'asr' | 'speaker';
  bytes: number;
}

/** Families the native `OnlineRecognizer` wiring implements. */
export type SherpaAsrKind = 'zipformer-transducer';

export interface SherpaStartOptions {
  asrModelId: string;
  asrKind: SherpaAsrKind;
  speakerModelId?: string;
  numThreads?: number;
  /** compute speaker embeddings and cluster them online (needs `speakerModelId`) */
  diarize: boolean;
  /** cosine similarity above which an utterance joins an existing cluster */
  speakerThreshold?: number;
}

export interface SherpaDownloadProgress {
  id: string;
  file: string;
  loaded: number;
  total: number;
  fileIndex: number;
  fileCount: number;
}

export interface SherpaResult {
  /** `s<n>`; interim updates of one utterance share the key of its final */
  segKey: string;
  text: string;
  isFinal: boolean;
  /** ms since `start()` */
  startMs: number;
  endMs: number;
  /** stable online-cluster id (`spk-1`, `spk-2`, …); finals only, diarization on */
  speakerLabel?: string;
  /** cosine similarity to the cluster centroid, 0..1 */
  speakerConfidence?: number;
  /** float32 little-endian base64 of the utterance embedding; finals only */
  speakerEmbeddingBase64?: string;
  speakerDim?: number;
}

export interface SherpaError {
  message: string;
  fatal: boolean;
  code?: string;
}

/**
 * Rejection codes (stable): `invalid`, `busy`, `checksum`, `network`, `space`, `storage`, `cancelled`, `not-installed`,
 * `unsupported`, `load-failed`, `not-started`.
 */
export interface SherpaOnnxEnginePlugin {
  getInstalledModels(): Promise<{ models: SherpaInstalledModel[]; freeBytes: number }>;
  /** Resumable per-file download with SHA-256 verification; resolves once every file is verified and the model is published. */
  downloadModel(o: { id: string; kind: 'asr' | 'speaker'; files: SherpaModelFile[] }): Promise<void>;
  cancelDownload(o: { id: string }): Promise<void>;
  deleteModel(o: { id: string }): Promise<void>;
  start(o: SherpaStartOptions): Promise<{ sampleRate: 16000 }>;
  /** 16 kHz mono PCM16 LE, ~100 ms chunks; queued natively, returns immediately */
  acceptAudio(o: { pcm16Base64: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(ev: 'downloadProgress', cb: (e: SherpaDownloadProgress) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'result', cb: (e: SherpaResult) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'error', cb: (e: SherpaError) => void): Promise<PluginListenerHandle>;
}

export const SherpaOnnxEngine = registerPlugin<SherpaOnnxEnginePlugin>('SherpaOnnxEngine');

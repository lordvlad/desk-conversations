/** Audio-side analysis building blocks (shared by the in-process and the worker transports). */

/** Speaker-embedding model: 16 kHz mono PCM (≥ 400 samples) → L2-normalised vector. */
export interface Embedder {
  /** embedding dimension (256 for WeSpeaker ResNet34) */
  readonly dim: number;
  /** runs are serialised internally; the returned vector is unit length */
  embed(pcm: Float32Array): Promise<Float32Array>;
  close(): void | Promise<void>;
}

/**
 * One VAD stream (stateful: carries the model's LSTM state between frames). `process` takes exactly one 512-sample
 * (32 ms @ 16 kHz) frame and resolves with the speech probability. Calls must be awaited in order.
 */
export interface VadStream {
  process(frame: Float32Array): Promise<number>;
  close(): void;
}

/** The read side of a PCM ring that the pipeline needs (`PcmRing` of `@dc/audio` satisfies it). */
export interface PcmReader {
  read(from: number, length: number): { data: Float32Array; from: number; lost: number };
}

export type AnalysisProgress = { loaded: number; total: number };

export type EmbedderChoice = 'auto' | 'fp32' | 'int8';
export type EmbedderVariant = 'fp32' | 'int8';

import type { SourceKind } from '@dc/core';

/** All PCM in the app is mono Float32 at 16 kHz. */
export const PCM_SAMPLE_RATE = 16000;
/** Frame size posted/consumed by the bus: 20 ms. */
export const PCM_FRAME_SAMPLES = 320;

/**
 * Called on the main thread for every 20 ms frame. `frame` is only valid during the call
 * (copy if you keep it). `startSample` is the absolute 16 kHz sample index of `frame[0]` since the
 * source started (ms = startSample / 16).
 */
export type PcmConsumer = (frame: Float32Array, startSample: number) => void;

export type LevelReading = {
  /** 0..1 linear RMS over the last frame */
  rms: number;
  /** 0..1 absolute peak over the last frame */
  peak: number;
  /** dBFS of rms, floor −100 */
  db: number;
};

/**
 * Single-producer, multi-consumer sample ring. When `crossOriginIsolated`, it is backed by a
 * SharedArrayBuffer that the worklet writes directly and workers can read (`shared`); otherwise it is
 * a plain buffer fed by `postMessage` copies. Readers keep their own cursors.
 */
export interface PcmRing {
  readonly capacity: number; // samples
  readonly shared: { buffer: SharedArrayBuffer } | null;
  /** total samples written so far (monotonic) */
  writeCursor(): number;
  /**
   * Copy samples in [from, from+length) into a new array. If `from` is older than the ring holds,
   * the result starts at the oldest available sample and `lost` reports the skipped count.
   */
  read(from: number, length: number): { data: Float32Array; from: number; lost: number };
  /** latest `seconds` of audio */
  readRecent(seconds: number): Float32Array;
}

export interface AudioSourceHandle {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
  /** the original live stream/track (consumers MUST `track.clone()` before handing it to an engine) */
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  readonly sampleRate: typeof PCM_SAMPLE_RATE;
  /** 'shared' = SharedArrayBuffer ring, 'postMessage' = fallback copies */
  readonly transport: 'shared' | 'postMessage';
  readonly ring: PcmRing;
  /** current level (updated every frame) */
  readonly level: LevelReading;
  readonly ended: boolean;
  subscribe(consumer: PcmConsumer): () => void;
  onLevel(cb: (l: LevelReading) => void): () => void;
  onEnded(cb: () => void): () => void;
  /** stops delivering PCM and mutes the track (`enabled=false`) */
  pause(): void;
  resume(): void;
  readonly paused: boolean;
  /** stops tracks, closes the AudioContext, detaches all consumers */
  stop(): Promise<void>;
}

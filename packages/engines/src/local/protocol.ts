import type { LocalDevice, PackId } from './packs';

/** main → worker */
export type WorkerRequest =
  | { type: 'load'; id: number; pack: PackId; device: LocalDevice; /** WASM threads (1 without cross-origin isolation) */ threads: number }
  | { type: 'transcribe'; id: number; audio: Float32Array; language: string; words: boolean }
  | { type: 'dispose' };

export type WordChunk = { text: string; t0: number; t1: number };

/** worker → main */
export type WorkerResponse =
  | { type: 'loaded'; id: number; device: LocalDevice; loadMs: number; threads: number }
  | { type: 'result'; id: number; text: string; chunks?: WordChunk[]; decodeMs: number }
  | { type: 'error'; id: number; code: WorkerErrorCode; message: string };

export type WorkerErrorCode = 'not-installed' | 'load-failed' | 'no-webgpu' | 'decode-failed';

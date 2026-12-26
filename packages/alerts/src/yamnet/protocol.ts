/** Messages between the main thread and `yamnet.worker.ts`. */
export type YamnetWorkerIn =
  | { type: 'init'; /** absolute URL of the `workers/ort/` directory (ends with `/`) */ ortBase: string }
  | { type: 'window'; id: number; samples: Float32Array };

export type YamnetWorkerOut =
  | { type: 'progress'; phase: 'runtime' | 'model'; loaded: number; total: number }
  | { type: 'ready' }
  | { type: 'error'; message: string; id?: number }
  | { type: 'scores'; id: number; scores: Float32Array };

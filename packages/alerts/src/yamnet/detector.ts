import type { AudioSourceHandle } from '@dc/audio';
import { YAMNET_SAMPLE_RATE, YAMNET_WINDOW_SAMPLES } from './constants';
import type { YamnetWorkerIn, YamnetWorkerOut } from './protocol';
import { WindowAssembler } from './windows';

export type DetectorStatus =
  | { state: 'idle' }
  | { state: 'loading'; phase: 'runtime' | 'model'; fraction: number }
  | { state: 'ready' }
  | { state: 'error'; message: string };

export type ScoredWindow = {
  sourceId: string;
  /** ms since the detector's epoch (`now() - epochMs`) when the window completed */
  endMs: number;
  durationMs: number;
  scores: Float32Array;
  rms: number;
};

export type SoundDetectorOptions = {
  /** URL of `workers/yamnet.worker.js` */
  workerUrl: string | URL;
  /** URL (ending with `/`) of the `workers/ort/` directory */
  ortBase: string;
  /** time base of `endMs` */
  epochMs: number;
  onWindow(w: ScoredWindow): void;
  onStatus(s: DetectorStatus): void;
  /** injectable for tests */
  createWorker?: (url: string | URL) => Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;
  now?: () => number;
};

export type SoundDetector = {
  /** starts analysing a source; returns a function that stops it */
  addSource(handle: Pick<AudioSourceHandle, 'id' | 'subscribe'>): () => void;
  close(): void;
};

/** Windows waiting for the worker; beyond this the oldest are dropped so a slow device never builds latency. */
const MAX_IN_FLIGHT = 3;

/**
 * Main-thread side of the sound-event pipeline: one worker for all sources. PCM frames of each source are cut into
 * YAMNet windows here (the worker only runs the model) and sent as transferable buffers: ~62 kB per window every
 * 0.49 s per source. The same path serves cross-origin-isolated and plain pages.
 */
export function createSoundDetector(o: SoundDetectorOptions): SoundDetector {
  const now = o.now ?? Date.now;
  const worker = (o.createWorker ?? ((url) => new Worker(url, { type: 'module', name: 'yamnet' })))(o.workerUrl);
  let ready = false;
  let closed = false;
  let nextId = 1;
  const inFlight = new Map<number, { sourceId: string; endMs: number; rms: number }>();
  const subs = new Set<() => void>();

  o.onStatus({ state: 'loading', phase: 'runtime', fraction: 0 });
  worker.onmessage = (ev: MessageEvent<YamnetWorkerOut>) => {
    const msg = ev.data;
    if (closed) return;
    switch (msg.type) {
      case 'progress':
        o.onStatus({ state: 'loading', phase: msg.phase, fraction: msg.total > 0 ? Math.min(1, msg.loaded / msg.total) : 0 });
        break;
      case 'ready':
        ready = true;
        o.onStatus({ state: 'ready' });
        break;
      case 'error':
        if (msg.id !== undefined) inFlight.delete(msg.id);
        else o.onStatus({ state: 'error', message: msg.message });
        break;
      case 'scores': {
        const w = inFlight.get(msg.id);
        inFlight.delete(msg.id);
        if (w) {
          o.onWindow({
            sourceId: w.sourceId,
            endMs: w.endMs,
            durationMs: (YAMNET_WINDOW_SAMPLES / YAMNET_SAMPLE_RATE) * 1000,
            scores: msg.scores,
            rms: w.rms,
          });
        }
        break;
      }
    }
  };
  worker.onerror = (e) => o.onStatus({ state: 'error', message: (e as ErrorEvent).message || 'worker failed' });
  worker.postMessage({ type: 'init', ortBase: o.ortBase } satisfies YamnetWorkerIn);

  return {
    addSource(handle) {
      const asm = new WindowAssembler((w) => {
        if (!ready || closed) return;
        if (inFlight.size >= MAX_IN_FLIGHT) {
          const oldest = inFlight.keys().next().value;
          if (oldest !== undefined) inFlight.delete(oldest);
        }
        const id = nextId++;
        inFlight.set(id, { sourceId: handle.id, endMs: now() - o.epochMs, rms: w.rms });
        worker.postMessage({ type: 'window', id, samples: w.samples } satisfies YamnetWorkerIn, [w.samples.buffer]);
      });
      const off = handle.subscribe((frame) => asm.push(frame));
      const stop = () => {
        off();
        asm.reset();
        subs.delete(stop);
      };
      subs.add(stop);
      return stop;
    },
    close() {
      if (closed) return;
      closed = true;
      for (const s of [...subs]) s();
      worker.terminate();
      inFlight.clear();
      o.onStatus({ state: 'idle' });
    },
  };
}

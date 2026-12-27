import { createMicSource, type LiveAudioSource } from '@dc/audio';
import {
  createWorkerSpeakerPipeline,
  QualityTracker,
  warmUpAnalysisModels,
  type EmbeddingWindow,
  type QualityFeedback,
  type SpeakerPipeline,
} from '@dc/analysis';
import { settingsStore } from '@dc/store';
import { ATTRIBUTION_SETTINGS } from '../speakers/api';

export type ModelsReady = { embedder: 'fp32' | 'int8'; provider: string };

let modelsPromise: Promise<ModelsReady> | undefined;

/**
 * Loads VAD + embedder into the analysis workers (cached in the browser after the first download, SHA-256 verified).
 * Calls share one in-flight load; a failure is not cached so "Try again" really retries.
 */
export function loadEnrollModels(onProgress: (fraction: number) => void): Promise<ModelsReady> {
  if (!modelsPromise) {
    const embedder = settingsStore.getState().getExtra<'auto' | 'fp32' | 'int8'>(ATTRIBUTION_SETTINGS.embedder, 'auto');
    const p = warmUpAnalysisModels({
      embedder,
      onProgress: ({ loaded, total }) => onProgress(total > 0 ? Math.min(1, loaded / total) : 0),
    });
    modelsPromise = p;
    p.catch(() => {
      if (modelsPromise === p) modelsPromise = undefined;
    });
  }
  return modelsPromise;
}

/** Fan-out of the level meter (≈ 50 readings/s): consumers write straight into the DOM, never through React state. */
const levelListeners = new Set<(db: number) => void>();
export function onEnrollLevel(cb: (db: number) => void): () => void {
  levelListeners.add(cb);
  return () => void levelListeners.delete(cb);
}

export type RecorderEvents = {
  /** throttled (≈ 6/s, immediately on state changes) quality readings of the current take */
  onQuality(personId: string, fb: QualityFeedback): void;
  /** a clean window of the current take (its embedding is the voiceprint material) */
  onClean(personId: string, embedding: Float32Array): void;
  /** the microphone stopped delivering (unplugged, permission revoked) */
  onEnded(): void;
};

export interface EnrollRecorder {
  /** starts a fresh take: resets the quality tracker; only audio from now on counts */
  beginTake(personId: string): void;
  /** stops counting audio (the microphone stays open for the next person) */
  endTake(): void;
  /** stops the pipeline and releases the microphone */
  close(): Promise<void>;
}

const QUALITY_INTERVAL_MS = 160;

/** Opens the microphone (with the user's audio constraints) and an analysis pipeline for the enrollment round. */
export async function openEnrollRecorder(events: RecorderEvents): Promise<EnrollRecorder> {
  const { audio } = settingsStore.getState();
  const handle: LiveAudioSource = await createMicSource({
    deviceId: audio.deviceId,
    echoCancellation: audio.echoCancellation,
    noiseSuppression: audio.noiseSuppression,
    autoGainControl: audio.autoGainControl,
  });
  let pipeline: SpeakerPipeline;
  try {
    pipeline = createWorkerSpeakerPipeline(handle, { sourceId: handle.id });
  } catch (e) {
    await handle.stop();
    throw e;
  }

  const tracker = new QualityTracker();
  let personId: string | undefined;
  let startMs = 0;
  let lastEmit = 0;
  let lastState = '';
  let closed = false;

  const emitQuality = (force: boolean) => {
    if (!personId) return;
    const fb = tracker.feedback();
    const key = `${fb.state}|${fb.clipping}|${fb.done}`;
    const now = performance.now();
    if (!force && key === lastState && now - lastEmit < QUALITY_INTERVAL_MS) return;
    lastState = key;
    lastEmit = now;
    events.onQuality(personId, fb);
  };

  const onWindow = (w: EmbeddingWindow) => {
    if (!personId || w.t0 < startMs) return;
    const before = tracker.feedback().cleanMs;
    const after = tracker.feedWindow(w).cleanMs;
    // the tracker counts only full, speech-dominated windows recorded under state "ok" — exactly the clean ones
    if (after > before) events.onClean(personId, w.emb);
    emitQuality(true);
  };

  const offPipeline = pipeline.subscribe((e) => {
    if (closed) return;
    if (e.type === 'frame') {
      if (!personId || e.frame.t < startMs) return;
      tracker.feedFrame(e.frame);
      emitQuality(false);
    } else if (e.type === 'window') {
      onWindow(e.window);
    }
  });
  const offLevel = handle.onLevel((l) => {
    for (const cb of levelListeners) cb(l.db);
  });
  const offEnded = handle.onEnded(() => {
    if (!closed) events.onEnded();
  });

  return {
    beginTake(id) {
      personId = id;
      startMs = handle.ring.writeCursor() / 16;
      tracker.reset();
      lastState = '';
      emitQuality(true);
    },
    endTake() {
      personId = undefined;
    },
    async close() {
      if (closed) return;
      closed = true;
      personId = undefined;
      offPipeline();
      offLevel();
      offEnded();
      pipeline.close();
      for (const cb of levelListeners) cb(-100);
      await handle.stop();
    },
  };
}

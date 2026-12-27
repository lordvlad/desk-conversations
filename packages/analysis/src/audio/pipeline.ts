import type { EmbeddingWindow, PipelineEvent, SpeakerPipeline, SpeechRegion, VoiceFrame } from '../speakers/contracts';
import { FrameChunker } from './chunker';
import { RegionTracker, type RegionConfig } from './regions';
import { VAD_FRAME_MS, VAD_FRAME_SAMPLES } from './silero';
import type { Embedder, PcmReader, VadStream } from './types';
import { WindowScheduler, type WindowConfig, type WindowSpec } from './windowing';

const SAMPLES_PER_MS = 16;

export type SpeakerPipelineCoreOptions = {
  sourceId: string;
  /** where window audio is read from when the window is due (`PcmRing` / `LocalPcmRing`) */
  ring: PcmReader;
  /** this pipeline's own VAD stream (closed with the pipeline) */
  vad: VadStream;
  /** shared embedder (NOT closed with the pipeline) */
  embedder: Embedder;
  regions?: Partial<RegionConfig>;
  windows?: Partial<WindowConfig>;
  /** embedding / VAD failures never stop the pipeline; they are reported here (default `console.error`) */
  onError?: (error: unknown) => void;
};

type Job = { t0: number; done: Promise<void> };

/** frames older than this (relative to the newest) are dropped from the speech-ratio log */
const FRAME_LOG_MS = 40_000;

/**
 * Transport-agnostic per-source pipeline: re-chunks pushed PCM into 512-sample VAD frames, tracks speech regions,
 * cuts them into embedding windows and embeds each window (audio is read from the ring when the window is due; a
 * window whose audio already left the ring is skipped). Events are delivered in order: `frame`s, `region` changes and
 * `window`s, a region always before its windows.
 */
export function createSpeakerPipelineCore(opts: SpeakerPipelineCoreOptions): SpeakerPipeline {
  const { sourceId, ring, vad, embedder } = opts;
  const onError = opts.onError ?? ((e: unknown) => console.error(`[speaker-pipeline ${sourceId}]`, e));
  const tracker = new RegionTracker(sourceId, opts.regions);
  const scheduler = new WindowScheduler(opts.windows);
  const subscribers = new Set<(e: PipelineEvent) => void>();

  const chunker = new FrameChunker(VAD_FRAME_SAMPLES);

  let vadChain: Promise<void> = Promise.resolve();
  let embedChain: Promise<void> = Promise.resolve();
  const jobs: Job[] = [];
  let windowCount = 0;
  let closed = false;
  const frameLog: { t: number; speech: boolean }[] = [];

  const emit = (e: PipelineEvent): void => {
    for (const cb of [...subscribers]) {
      try {
        cb(e);
      } catch (err) {
        onError(err);
      }
    }
  };

  const schedule = (spec: WindowSpec): void => {
    const id = `${sourceId}:${windowCount++}`;
    const done = embedChain.then(async () => {
      if (closed) return;
      try {
        const win = await embedWindow(id, spec);
        if (win && !closed) emit({ type: 'window', window: win });
      } catch (e) {
        onError(e);
      }
    });
    embedChain = done;
    const job: Job = { t0: spec.t0, done };
    jobs.push(job);
    void done.then(() => {
      const i = jobs.indexOf(job);
      if (i >= 0) jobs.splice(i, 1);
    });
  };

  const embedWindow = async (id: string, spec: WindowSpec): Promise<EmbeddingWindow | undefined> => {
    const from = Math.round(spec.t0 * SAMPLES_PER_MS);
    const length = Math.round((spec.t1 - spec.t0) * SAMPLES_PER_MS);
    const got = ring.read(from, length);
    if (got.lost > 0 || got.from !== from || got.data.length < length) return undefined; // audio left the ring
    const pcm = got.data;
    let energy = 0;
    for (let i = 0; i < pcm.length; i++) energy += pcm[i]! * pcm[i]!;
    let frames = 0;
    let speech = 0;
    for (const f of frameLog) {
      if (f.t >= spec.t0 && f.t + VAD_FRAME_MS <= spec.t1) {
        frames++;
        if (f.speech) speech++;
      }
    }
    const emb = await embedder.embed(pcm);
    return {
      id,
      sourceId,
      regionId: spec.regionId,
      t0: spec.t0,
      t1: spec.t1,
      emb,
      rms: Math.sqrt(energy / pcm.length),
      speechRatio: frames > 0 ? speech / frames : 0,
      short: spec.short,
    };
  };

  const regionEvent = (region: SpeechRegion): void => {
    emit({ type: 'region', region });
    if (region.open) {
      for (const w of scheduler.update(region)) schedule(w);
    } else {
      for (const w of scheduler.close(region)) schedule(w);
    }
  };

  const onFrame = async (t: number, samples: Float32Array): Promise<void> => {
    const p = await vad.process(samples);
    if (closed) return;
    let energy = 0;
    for (let i = 0; i < samples.length; i++) energy += samples[i]! * samples[i]!;
    const { speech, events } = tracker.push(t, p);
    const frame: VoiceFrame = { t, speech, p, rms: Math.sqrt(energy / samples.length) };
    frameLog.push({ t, speech });
    while (frameLog.length > 0 && frameLog[0]!.t < t - FRAME_LOG_MS) frameLog.shift();
    emit({ type: 'frame', frame });
    for (const r of events) regionEvent(r);
    // the open region grew with this frame: full windows may have become complete
    const live = tracker.current();
    if (live && !events.some((e) => e.open)) for (const w of scheduler.update(live)) schedule(w);
  };

  const enqueueVad = (task: () => Promise<void> | void): void => {
    vadChain = vadChain.then(task).catch((e: unknown) => onError(e));
  };

  const closeRegions = (): void => {
    for (const r of tracker.flush()) regionEvent(r);
  };

  const waitAll = async (upTo: number): Promise<void> => {
    await vadChain;
    for (;;) {
      const pending = jobs.filter((j) => j.t0 < upTo);
      if (pending.length === 0) return;
      await Promise.all(pending.map((j) => j.done));
    }
  };

  return {
    sourceId,

    push(frame, startSample) {
      if (closed) return;
      // a gap in the stream ends the current region (the chunker realigns by itself)
      if (chunker.isGap(startSample)) enqueueVad(closeRegions);
      chunker.push(frame, startSample, (samples, start) => {
        const t = start / SAMPLES_PER_MS;
        enqueueVad(() => onFrame(t, samples));
      });
    },

    subscribe(cb) {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },

    async flush() {
      if (closed) return;
      enqueueVad(closeRegions);
      await waitAll(Infinity);
    },

    async settle(audioMs, timeoutMs) {
      if (closed) return;
      const { promise: timeout, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, timeoutMs);
      try {
        await Promise.race([waitAll(audioMs), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },

    close() {
      if (closed) return;
      closed = true;
      subscribers.clear();
      vad.close();
    },
  };
}

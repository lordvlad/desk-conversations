/**
 * Public main-thread API of the audio-side analysis (workers underneath): voice activity for a live source, the
 * full per-source speaker pipeline, and the model warm-up. Models and both workers are shared by all callers.
 */
import type { AudioSourceHandle } from '@dc/audio';
import type { SpeakerPipeline, VoiceActivity, VoiceFrame } from '../speakers/contracts';
import { FrameChunker } from './chunker';
import { createSpeakerPipelineCore, type SpeakerPipelineCoreOptions } from './pipeline';
import { SpeechGate } from './regions';
import { VAD_FRAME_SAMPLES } from './silero';
import type { Embedder, EmbedderVariant, PcmReader, VadStream } from './types';
import { ensureAnalysisRuntime, ensureVad, type AnalysisOptions } from './workerClient';

/** frames queued while the models are still loading (32 ms each); beyond this new frames are dropped */
const MAX_BACKLOG_FRAMES = 1000;
const SAMPLES_PER_MS = 16;

/** Loads both models into the workers once (Cache API + progress) and reports what is running. */
export async function warmUpAnalysisModels(opts?: AnalysisOptions): Promise<{ embedder: EmbedderVariant; provider: string }> {
  const r = await ensureAnalysisRuntime(opts);
  return { embedder: r.variant, provider: r.provider };
}

const reporter = (label: string): ((e: unknown) => void) => {
  const seen = new Set<string>();
  return (e) => {
    const text = e instanceof Error ? e.message : String(e);
    if (seen.has(text)) return;
    seen.add(text);
    console.error(`[${label}]`, e);
  };
};

/**
 * Voice activity of one live source: 32 ms frames (the 20 ms PCM frames are re-chunked to Silero's 512 samples),
 * `p` = model probability, `speech` = hysteresis-smoothed (on ≥ 0.5, off ≤ 0.35), `rms` = linear rms of the frame.
 * Frames that arrive while the models still load are queued (≤ ~32 s).
 */
export function createVad(handle: Pick<AudioSourceHandle, 'subscribe'>, opts?: AnalysisOptions): VoiceActivity {
  const subscribers = new Set<(f: VoiceFrame) => void>();
  const report = reporter('vad');
  const gate = new SpeechGate();
  const chunker = new FrameChunker(VAD_FRAME_SAMPLES);
  const streamPromise = ensureAnalysisRuntime(opts).then((r) => r.vad.openStream());
  streamPromise.catch(report);
  let chain: Promise<void> = Promise.resolve();
  let queued = 0;
  let closed = false;

  const off = handle.subscribe((frame, startSample) => {
    if (closed) return;
    chunker.push(frame, startSample, (chunk, start) => {
      if (queued >= MAX_BACKLOG_FRAMES) return;
      queued++;
      let energy = 0;
      for (let i = 0; i < chunk.length; i++) energy += chunk[i]! * chunk[i]!;
      const rms = Math.sqrt(energy / chunk.length);
      const t = start / SAMPLES_PER_MS;
      chain = chain.then(async () => {
        try {
          const p = await (await streamPromise).process(chunk);
          if (closed) return;
          const out: VoiceFrame = { t, speech: gate.update(p), p, rms };
          for (const cb of [...subscribers]) cb(out);
        } catch (e) {
          report(e);
        } finally {
          queued--;
        }
      });
    });
  });

  return {
    subscribe(cb) {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    close() {
      if (closed) return;
      closed = true;
      off();
      subscribers.clear();
      void streamPromise.then((s) => s.close(), () => undefined);
    },
  };
}

/**
 * Silero speech detection for a caller that drives the frames itself and needs the answer for each one before it
 * continues (`createVad` reports asynchronously). Loads the VAD model only. Call `detect` with consecutive frames,
 * one at a time.
 */
export function createSpeechDetector(opts?: AnalysisOptions): {
  ready: Promise<unknown>;
  detect(frame: Float32Array, startSample: number): Promise<boolean>;
  close(): void;
} {
  const gate = new SpeechGate();
  const chunker = new FrameChunker(VAD_FRAME_SAMPLES);
  const stream = ensureVad(opts).then((vad) => vad.openStream());
  stream.catch(() => undefined); // reported by `ready` and `detect`
  return {
    ready: stream,
    async detect(frame, startSample) {
      const chunks: Float32Array[] = [];
      chunker.push(frame, startSample, (chunk) => chunks.push(chunk));
      const s = await stream;
      for (const chunk of chunks) gate.update(await s.process(chunk));
      return gate.speech;
    },
    close() {
      void stream.then((s) => s.close(), () => undefined);
    },
  };
}

export type WorkerPipelineOptions = AnalysisOptions & {
  /** default `handle.id` */
  sourceId?: string;
} & Pick<SpeakerPipelineCoreOptions, 'regions' | 'windows'>;

/**
 * Full local analysis of one live source (VAD → speech regions → embedding windows) on the shared workers. Audio for
 * the windows is read from `handle.ring`. Pushing starts immediately; work queues until the models are ready.
 */
export function createWorkerSpeakerPipeline(
  handle: Pick<AudioSourceHandle, 'id' | 'subscribe'> & { ring: PcmReader },
  opts: WorkerPipelineOptions = {},
): SpeakerPipeline {
  const runtime = ensureAnalysisRuntime(opts);
  const streamPromise = runtime.then((r) => r.vad.openStream());
  const report = reporter(`speaker-pipeline ${opts.sourceId ?? handle.id}`);
  streamPromise.catch(() => undefined); // surfaced through the first failing `process`

  const vad: VadStream = {
    process: async (frame) => (await streamPromise).process(frame),
    close: () => void streamPromise.then((s) => s.close(), () => undefined),
  };
  let dim = 0;
  void runtime.then((r) => (dim = r.embedder.dim), () => undefined);
  const embedder: Embedder = {
    get dim() {
      return dim;
    },
    embed: async (pcm) => (await runtime).embedder.embed(pcm),
    close() {},
  };

  const core = createSpeakerPipelineCore({
    sourceId: opts.sourceId ?? handle.id,
    ring: handle.ring,
    vad,
    embedder,
    regions: opts.regions,
    windows: opts.windows,
    onError: report,
  });
  const off = handle.subscribe((frame, startSample) => core.push(frame, startSample));
  return {
    ...core,
    close() {
      off();
      core.close();
    },
  };
}

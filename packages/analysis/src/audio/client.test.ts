import { afterEach, describe, expect, test } from 'bun:test';
import type { EmbeddingWindow, PipelineEvent, VoiceFrame } from '../speakers/contracts';
import { createVad, createWorkerSpeakerPipeline, warmUpAnalysisModels } from './client';
import { PcmHistory } from './history';
import { SileroVadStream } from './silero';
import type { VadStream } from './types';
import { shutdownAnalysis, type AnalysisOptions, type WorkerLike } from './workerClient';
import {
  createEmbedderWorkerHandler,
  createVadWorkerHandler,
  type EmbedderRequest,
  type EmbedderResponse,
  type VadRequest,
  type VadResponse,
} from './workerProtocol';

/** an in-memory worker: structured-clones messages (with transfer) into the handler, answers asynchronously */
class FakeWorker<Req, Res> implements WorkerLike {
  terminated = false;
  readonly received: Req[] = [];
  private readonly listeners: ((e: MessageEvent) => void)[] = [];
  private readonly errorListeners: ((e: ErrorEvent) => void)[] = [];
  private handler!: (msg: Req) => Promise<void>;

  bind(make: (post: (msg: Res, transfer?: Transferable[]) => void) => (msg: Req) => Promise<void>): this {
    this.handler = make((msg, transfer) => {
      const data = structuredClone(msg, { transfer: transfer ?? [] });
      queueMicrotask(() => this.listeners.forEach((l) => l({ data } as MessageEvent)));
    });
    return this;
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    if (this.terminated) return;
    const data = structuredClone(message, { transfer: transfer ?? [] }) as Req;
    this.received.push(data);
    queueMicrotask(() => void this.handler(data));
  }

  addEventListener(type: 'message' | 'error', cb: ((e: MessageEvent) => void) & ((e: ErrorEvent) => void)): void {
    (type === 'message' ? this.listeners : this.errorListeners).push(cb);
  }

  terminate(): void {
    this.terminated = true;
  }

  crash(message: string): void {
    this.errorListeners.forEach((l) => l({ message } as ErrorEvent));
  }
}

/** p = first sample of the frame; embedding = [mean(pcm), 1] normalised */
function rig(opts: { failVadInit?: boolean } = {}) {
  const vadWorkers: FakeWorker<VadRequest, VadResponse>[] = [];
  const embedderWorkers: FakeWorker<EmbedderRequest, EmbedderResponse>[] = [];
  const streams: VadStream[] = [];
  const counters = { loads: 0, vadStreamsOpened: 0, closedStreams: 0 };
  const options: AnalysisOptions = {
    baseUri: 'https://example.test/app/',
    loadModels: async () => {
      counters.loads++;
      return { vad: new Uint8Array([1, 2, 3]), embedder: new Uint8Array([4, 5, 6]), variant: 'int8' };
    },
    createWorker: (file) => {
      if (file === 'dc-vad.worker.js') {
        const w = new FakeWorker<VadRequest, VadResponse>().bind((post) =>
          createVadWorkerHandler(async (model, baseUri) => {
            expect([...model]).toEqual([1, 2, 3]);
            expect(baseUri).toBe('https://example.test/app/');
            if (opts.failVadInit) throw new Error('wasm missing');
            return {
              createStream: () => {
                counters.vadStreamsOpened++;
                const s = new SileroVadStream(async (input) => ({ p: input[64]!, state: new Float32Array(256) }));
                streams.push(s);
                return { process: (f) => s.process(f), close: () => void counters.closedStreams++ };
              },
              close: () => undefined,
            };
          }, post),
        );
        vadWorkers.push(w);
        return w;
      }
      const w = new FakeWorker<EmbedderRequest, EmbedderResponse>().bind((post) =>
        createEmbedderWorkerHandler(async (model, variant) => {
          expect([...model]).toEqual([4, 5, 6]);
          expect(variant).toBe('int8');
          return {
            dim: 2,
            provider: 'wasm',
            embed: async (pcm) => {
              const mean = pcm.reduce((a, b) => a + b, 0) / pcm.length;
              const n = Math.hypot(mean, 1);
              return Float32Array.from([mean / n, 1 / n]);
            },
            close: () => undefined,
          };
        }, post),
      );
      embedderWorkers.push(w);
      return w;
    },
  };
  return { options, vadWorkers, embedderWorkers, counters };
}

/** a fake `AudioSourceHandle` pushing 20 ms frames of constant `level` */
function source(id: string) {
  const ring = new PcmHistory();
  const consumers = new Set<(f: Float32Array, start: number) => void>();
  let cursor = 0;
  return {
    id,
    ring,
    subscribe(cb: (f: Float32Array, start: number) => void) {
      consumers.add(cb);
      return () => consumers.delete(cb);
    },
    play(level: number, ms: number): void {
      for (let n = 0; n < ms / 20; n++) {
        const frame = new Float32Array(320).fill(level);
        ring.write(frame, cursor);
        for (const c of [...consumers]) c(frame, cursor);
        cursor += 320;
      }
    },
    listeners: () => consumers.size,
  };
}

/** yields to the microtask queue until `cond()` holds (bounded, so a bug fails instead of hanging) */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 100_000 && !cond(); i++) await Promise.resolve();
  if (!cond()) throw new Error('condition never became true');
}

afterEach(async () => {
  await shutdownAnalysis();
});

describe('worker clients over a fake worker transport', () => {
  test('warmUpAnalysisModels loads once, reports variant/provider, and is shared by later calls', async () => {
    const r = rig();
    expect(await warmUpAnalysisModels(r.options)).toEqual({ embedder: 'int8', provider: 'wasm' });
    expect(await warmUpAnalysisModels(r.options)).toEqual({ embedder: 'int8', provider: 'wasm' });
    expect(r.counters.loads).toBe(1);
    expect(r.vadWorkers).toHaveLength(1);
    expect(r.embedderWorkers).toHaveLength(1);
  });

  test('a failing worker init rejects, terminates the workers and lets the next call retry', async () => {
    const bad = rig({ failVadInit: true });
    await expect(warmUpAnalysisModels(bad.options)).rejects.toThrow('wasm missing');
    expect(bad.vadWorkers[0]!.terminated).toBe(true);
    expect(bad.embedderWorkers[0]!.terminated).toBe(true);
    const good = rig();
    expect(await warmUpAnalysisModels(good.options)).toEqual({ embedder: 'int8', provider: 'wasm' });
  });

  test('createVad: 320-sample frames become 32 ms VoiceFrames with smoothed speech, p and rms; close frees the stream', async () => {
    const r = rig();
    const src = source('mic');
    const vad = createVad(src, r.options);
    const frames: VoiceFrame[] = [];
    vad.subscribe((f) => frames.push(f));
    src.play(0.01, 320); // 10 chunks of silence … 
    src.play(0.7, 640); // … 20 chunks of speech
    src.play(0.4, 160); // between the thresholds: hysteresis keeps speech on
    await warmUpAnalysisModels(r.options);
    await until(() => frames.length === 35); // 1120 ms of audio = 35 chunks
    expect(frames[0]).toMatchObject({ t: 0, speech: false });
    expect(frames[0]!.p).toBeCloseTo(0.01, 5);
    expect(frames[0]!.rms).toBeCloseTo(0.01, 5);
    expect(frames.map((f) => f.t)).toEqual(frames.map((_, i) => i * 32));
    expect(frames.findIndex((f) => f.speech)).toBe(10); // 320 ms of silence = 10 chunks, then p = 0.7
    expect(frames.slice(10).every((f) => f.speech)).toBe(true); // incl. the last five at p = 0.4 (hysteresis)
    expect(frames[34]!.p).toBeCloseTo(0.4, 5);
    vad.close();
    await until(() => r.counters.closedStreams === 1);
    expect(src.listeners()).toBe(0);
  });

  test('two sources share one VAD worker and one embedder worker; windows arrive per source', async () => {
    const r = rig();
    const a = source('mic');
    const b = source('tab');
    const pa = createWorkerSpeakerPipeline(a, r.options);
    const pb = createWorkerSpeakerPipeline(b, { ...r.options, sourceId: 'remote' });
    const wins: Record<string, EmbeddingWindow[]> = { mic: [], remote: [] };
    for (const [p, key] of [[pa, 'mic'], [pb, 'remote']] as const) {
      p.subscribe((e: PipelineEvent) => {
        if (e.type === 'window') wins[key]!.push(e.window);
      });
    }
    a.play(0.5, 3000);
    a.play(0.001, 1000);
    b.play(0.6, 2000);
    b.play(0.001, 1000);
    await Promise.all([pa.flush(), pb.flush()]);
    expect(r.vadWorkers).toHaveLength(1);
    expect(r.embedderWorkers).toHaveLength(1);
    expect(r.counters.vadStreamsOpened).toBe(2);
    // 3 s of speech: the 94th 32 ms chunk starts with speech → region ends at 3008 ms → three full windows, no tail (8 ms uncovered)
    expect(wins.mic!.map((w) => [w.t0, w.t1, w.short])).toEqual([
      [0, 1500, false],
      [750, 2250, false],
      [1500, 3000, false],
    ]);
    expect(wins.remote!.every((w) => w.sourceId === 'remote')).toBe(true);
    // the fake embedder encodes the window's mean amplitude → audio really came from each source's own ring
    expect(wins.mic![0]!.emb[0]).toBeCloseTo(0.5 / Math.hypot(0.5, 1), 4);
    expect(wins.remote![0]!.emb[0]).toBeCloseTo(0.6 / Math.hypot(0.6, 1), 4);
    pa.close();
    pb.close();
    await until(() => r.counters.closedStreams === 2);
    expect(a.listeners() + b.listeners()).toBe(0);
  });

  test('a pipeline created before the models are ready queues its audio and catches up', async () => {
    const r = rig();
    const src = source('mic');
    const p = createWorkerSpeakerPipeline(src, r.options); // starts loading
    const windows: EmbeddingWindow[] = [];
    p.subscribe((e) => {
      if (e.type === 'window') windows.push(e.window);
    });
    src.play(0.5, 2000);
    src.play(0.001, 800);
    await p.flush();
    expect(windows.map((w) => [w.t0, w.t1, w.short])).toEqual([
      [0, 1500, false],
      [516, 2016, true],
    ]);
  });

  test('a crashed worker rejects outstanding requests instead of hanging', async () => {
    const r = rig();
    await warmUpAnalysisModels(r.options);
    const src = source('mic');
    const p = createWorkerSpeakerPipeline(src, { ...r.options });
    r.embedderWorkers[0]!.crash('out of memory');
    src.play(0.5, 2000);
    src.play(0.001, 800);
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      await p.flush();
    } finally {
      console.error = orig;
    }
    expect(errors.length).toBeGreaterThan(0);
  });
});

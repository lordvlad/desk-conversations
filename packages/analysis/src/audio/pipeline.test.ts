import { describe, expect, jest, test } from 'bun:test';
import type { EmbeddingWindow, PipelineEvent, SpeakerPipeline, SpeechRegion, VoiceFrame } from '../speakers/contracts';
import { PcmHistory } from './history';
import { createSpeakerPipelineCore } from './pipeline';
import type { Embedder, VadStream } from './types';

const SPEECH = 0.6;
const QUIET = 0.01;

/** audio = per-32 ms-chunk constant: the fake VAD reads p from the first sample (so 0.6 = speech, 0.01 = silence) */
function audio(...parts: [level: number, ms: number][]): Float32Array {
  const total = parts.reduce((n, [, ms]) => n + ms * 16, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const [level, ms] of parts) {
    out.fill(level, at, at + ms * 16);
    at += ms * 16;
  }
  return out;
}

type FakeVad = VadStream & { closed: boolean };
function fakeVad(): FakeVad {
  return {
    closed: false,
    process: async (frame) => frame[0]!,
    close() {
      this.closed = true;
    },
  };
}

type FakeEmbedder = Embedder & { lengths: number[] };
function fakeEmbedder(wait: (call: number) => Promise<void> = async () => undefined): FakeEmbedder {
  const lengths: number[] = [];
  return {
    dim: 2,
    lengths,
    async embed(pcm) {
      const call = lengths.push(pcm.length);
      await wait(call);
      return Float32Array.from([1, 0]);
    },
    close() {},
  };
}

function rig(opts: { capacity?: number; embedder?: FakeEmbedder; vad?: FakeVad } = {}) {
  const history = new PcmHistory(opts.capacity);
  const vad = opts.vad ?? fakeVad();
  const embedder = opts.embedder ?? fakeEmbedder();
  const core = createSpeakerPipelineCore({ sourceId: 'mic', ring: history, vad, embedder, onError: (e) => errors.push(e) });
  const errors: unknown[] = [];
  const events: PipelineEvent[] = [];
  core.subscribe((e) => events.push(e));
  const pipeline: SpeakerPipeline = {
    ...core,
    push(frame, startSample) {
      history.write(frame, startSample);
      core.push(frame, startSample);
    },
  };
  const feed = (pcm: Float32Array, start = 0, frameSamples = 320): void => {
    for (let s = 0; s < pcm.length; s += frameSamples) pipeline.push(pcm.subarray(s, Math.min(pcm.length, s + frameSamples)), start + s);
  };
  const windows = (): EmbeddingWindow[] => events.flatMap((e) => (e.type === 'window' ? [e.window] : []));
  const regions = (): SpeechRegion[] => events.flatMap((e) => (e.type === 'region' ? [e.region] : []));
  const frames = (): VoiceFrame[] => events.flatMap((e) => (e.type === 'frame' ? [e.frame] : []));
  return { pipeline, feed, events, windows, regions, frames, errors, vad, embedder, history };
}

describe('createSpeakerPipelineCore', () => {
  test('4 s of speech: region opens before its first window, windows every 0.75 s, ids/rms/speechRatio filled in', async () => {
    const r = rig();
    r.feed(audio([SPEECH, 4000], [QUIET, 1000]));
    await r.pipeline.flush();
    expect(r.regions().map((x) => [x.open, x.t0, x.t1])).toEqual([
      [true, 0, 256],
      [false, 0, 4000],
    ]);
    const w = r.windows();
    expect(w.map((x) => [x.t0, x.t1, x.short])).toEqual([
      [0, 1500, false],
      [750, 2250, false],
      [1500, 3000, false],
      [2250, 3750, false],
    ]);
    expect(w.map((x) => x.id)).toEqual(['mic:0', 'mic:1', 'mic:2', 'mic:3']);
    expect(w.every((x) => x.sourceId === 'mic' && x.regionId === 1)).toBe(true);
    expect(w[0]!.rms).toBeCloseTo(SPEECH, 5);
    expect(w[0]!.speechRatio).toBe(1);
    expect(r.embedder.lengths).toEqual([24000, 24000, 24000, 24000]);
    // region event precedes the first window event
    const firstRegion = r.events.findIndex((e) => e.type === 'region');
    const firstWindow = r.events.findIndex((e) => e.type === 'window');
    expect(firstRegion).toBeLessThan(firstWindow);
    expect(r.errors).toEqual([]);
  });

  test('tail window when the region closes with ≥ 300 ms uncovered; flush() closes a still-open region', async () => {
    const r = rig();
    r.feed(audio([SPEECH, 2688], [QUIET, 1000])); // 84 frames: 438 ms beyond the last full window
    await r.pipeline.flush();
    expect(r.windows().map((x) => [x.t0, x.t1, x.short])).toEqual([
      [0, 1500, false],
      [750, 2250, false],
      [1188, 2688, true],
    ]);
    const r2 = rig();
    r2.feed(audio([SPEECH, 1000]));
    expect(r2.regions()).toEqual([]);
    await r2.pipeline.flush();
    expect(r2.regions().at(-1)).toMatchObject({ open: false, t0: 0, t1: 992 });
    expect(r2.windows().map((x) => [x.t0, x.t1, x.short])).toEqual([[0, 992, true]]);
  });

  test('speechRatio is the share of VAD speech frames inside the window', async () => {
    const r = rig();
    // 1.0 s speech, 0.1 s silence (bridged), 1.0 s speech → one region 0–2.1 s; window [0,1500] has 0.1 s silence
    r.feed(audio([SPEECH, 1000], [QUIET, 100], [SPEECH, 1000], [QUIET, 1000]));
    await r.pipeline.flush();
    const first = r.windows()[0]!;
    expect([first.t0, first.t1]).toEqual([0, 1500]);
    expect(first.speechRatio).toBeGreaterThan(0.85);
    expect(first.speechRatio).toBeLessThan(0.98); // ≈ 43 speech frames of 46 → 0.93 (a 100 ms gap is bridged, silence ≥ 150 ms would split)
  });

  test('frame events: 32 ms grid, hysteresis-smoothed speech flag, p and rms', async () => {
    const r = rig();
    r.feed(audio([QUIET, 96], [SPEECH, 96], [QUIET, 64]));
    await r.pipeline.flush();
    const f = r.frames();
    expect(f.map((x) => x.t)).toEqual([0, 32, 64, 96, 128, 160, 192, 224]);
    expect(f.map((x) => x.speech)).toEqual([false, false, false, true, true, true, false, false]);
    expect(f[3]!.p).toBeCloseTo(SPEECH, 5);
    expect(f[3]!.rms).toBeCloseTo(SPEECH, 5);
    expect(f[0]!.rms).toBeCloseTo(QUIET, 5);
  });

  test('frames of any size are re-chunked into 512-sample VAD frames', async () => {
    const a = rig();
    const b = rig();
    const pcm = audio([SPEECH, 3000], [QUIET, 800]);
    a.feed(pcm, 0, 320);
    b.feed(pcm, 0, 77);
    await Promise.all([a.pipeline.flush(), b.pipeline.flush()]);
    expect(b.frames()).toEqual(a.frames());
    expect(b.windows().map((x) => [x.t0, x.t1])).toEqual(a.windows().map((x) => [x.t0, x.t1]));
  });

  test('a pipeline attached mid-stream (startSample ≠ 0) uses absolute audio ms', async () => {
    const r = rig();
    const start = 16000 * 60;
    r.feed(audio([SPEECH, 2000], [QUIET, 800]), start);
    await r.pipeline.flush();
    expect(r.regions()[0]!.t0).toBe(60000);
    expect(r.windows()[0]).toMatchObject({ t0: 60000, t1: 61500 });
  });

  test('a gap in the stream closes the region and starts a new one', async () => {
    const r = rig();
    r.feed(audio([SPEECH, 1000]), 0);
    r.feed(audio([SPEECH, 1000]), 16000 * 10);
    await r.pipeline.flush();
    const closed = r.regions().filter((x) => !x.open);
    expect(closed.map((x) => [x.id, x.t0, x.t1])).toEqual([
      [1, 0, 992],
      [2, 10000, 10992],
    ]);
    expect(r.windows().map((x) => [x.regionId, x.t0, x.t1])).toEqual([
      [1, 0, 992],
      [2, 10000, 10992],
    ]);
  });

  test('windows whose audio already left the ring are skipped (ids stay unique)', async () => {
    const r = rig({ capacity: 16000 * 3 });
    r.feed(audio([SPEECH, 4000], [QUIET, 1000])); // all 5 s are pushed before the first window is processed → only the newest 3 s remain
    await r.pipeline.flush();
    expect(r.windows().map((x) => [x.id, x.t0])).toEqual([['mic:3', 2250]]);
    expect(r.errors).toEqual([]);
  });

  test('an embedder failure drops that window only and is reported', async () => {
    const failing = fakeEmbedder(async (call) => {
      if (call === 2) throw new Error('boom');
    });
    const r = rig({ embedder: failing });
    r.feed(audio([SPEECH, 3000], [QUIET, 1000]));
    await r.pipeline.flush();
    expect(r.windows().map((x) => x.t0)).toEqual([0, 1500]);
    expect(r.errors).toHaveLength(1);
  });

  test('settle() waits for scheduled windows that start before audioMs, not for later ones', async () => {
    const first = Promise.withResolvers<void>();
    const never = Promise.withResolvers<void>();
    const r = rig({ embedder: fakeEmbedder((call) => (call === 1 ? first.promise : never.promise)) });
    r.feed(audio([SPEECH, 4000], [QUIET, 1000]));
    let settled = false;
    const p = r.pipeline.settle(100, 60_000).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    first.resolve();
    await p;
    expect(r.windows().map((x) => x.t0)).toEqual([0]);
    never.resolve();
    await r.pipeline.flush();
  });

  test('settle() gives up after timeoutMs', async () => {
    jest.useFakeTimers();
    try {
      const never = Promise.withResolvers<void>();
      const r = rig({ embedder: fakeEmbedder(() => never.promise) });
      r.feed(audio([SPEECH, 2000], [QUIET, 1000]));
      let done = false;
      const p = r.pipeline.settle(5000, 250).then(() => {
        done = true;
      });
      await Promise.resolve();
      expect(done).toBe(false);
      jest.advanceTimersByTime(249);
      await Promise.resolve();
      expect(done).toBe(false);
      jest.advanceTimersByTime(1);
      await p;
      expect(done).toBe(true);
      never.resolve();
    } finally {
      jest.useRealTimers();
    }
  });

  test('close() closes the VAD stream (not the embedder), stops events and ignores further input', async () => {
    const r = rig();
    r.feed(audio([SPEECH, 500]));
    r.pipeline.close();
    expect(r.vad.closed).toBe(true);
    const before = r.events.length;
    r.feed(audio([SPEECH, 2000]), 8000);
    await r.pipeline.flush();
    expect(r.events.length).toBe(before);
  });
});

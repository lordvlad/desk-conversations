import { describe, expect, test } from 'bun:test';
import { createSoundDetector, type DetectorStatus, type ScoredWindow } from './detector';
import type { YamnetWorkerIn, YamnetWorkerOut } from './protocol';

function setup() {
  const posted: YamnetWorkerIn[] = [];
  let terminated = false;
  const worker = {
    onmessage: null as ((ev: MessageEvent<YamnetWorkerOut>) => void) | null,
    onerror: null as ((ev: ErrorEvent) => void) | null,
    postMessage: (m: YamnetWorkerIn) => void posted.push(m),
    terminate: () => void (terminated = true),
  };
  const statuses: DetectorStatus[] = [];
  const windows: ScoredWindow[] = [];
  let clock = 10_000;
  const detector = createSoundDetector({
    workerUrl: 'w.js',
    ortBase: 'https://x.test/workers/ort/',
    epochMs: 4_000,
    now: () => clock,
    onStatus: (s) => statuses.push(s),
    onWindow: (w) => windows.push(w),
    createWorker: () => worker as never,
  });
  const reply = (m: YamnetWorkerOut) => worker.onmessage?.({ data: m } as MessageEvent<YamnetWorkerOut>);
  let cb: ((f: Float32Array, s: number) => void) | undefined;
  const handle = { id: 'mic', subscribe: (c: typeof cb) => ((cb = c), () => void (cb = undefined)) } as never;
  const feed = (samples: number) => cb?.(new Float32Array(samples).fill(0.1), 0);
  return { posted, statuses, windows, detector, reply, handle, feed, tick: (ms: number) => (clock += ms), terminated: () => terminated };
}

describe('createSoundDetector', () => {
  test('initialises the worker with the ORT location and reports loading progress and readiness', () => {
    const t = setup();
    expect(t.posted[0]).toEqual({ type: 'init', ortBase: 'https://x.test/workers/ort/' });
    t.reply({ type: 'progress', phase: 'model', loaded: 8, total: 16 });
    t.reply({ type: 'ready' });
    expect(t.statuses.at(-2)).toEqual({ state: 'loading', phase: 'model', fraction: 0.5 });
    expect(t.statuses.at(-1)).toEqual({ state: 'ready' });
  });

  test('audio before the model is ready is dropped; afterwards windows are sent and scored in session time', () => {
    const t = setup();
    t.detector.addSource(t.handle);
    t.feed(15600);
    expect(t.posted.filter((m) => m.type === 'window')).toHaveLength(0);
    t.reply({ type: 'ready' });
    t.tick(1000);
    t.feed(7800 + 7800); // one hop after the first window was cut → windows keep coming
    const sent = t.posted.filter((m): m is Extract<YamnetWorkerIn, { type: 'window' }> => m.type === 'window');
    expect(sent.length).toBeGreaterThan(0);
    const first = sent[0]!;
    expect(first.samples).toHaveLength(15600);
    t.reply({ type: 'scores', id: first.id, scores: new Float32Array(521).fill(0.5) });
    expect(t.windows).toHaveLength(1);
    expect(t.windows[0]).toMatchObject({ sourceId: 'mic', endMs: 10_000 + 1000 - 4000, durationMs: 975 });
    expect(t.windows[0]?.rms).toBeCloseTo(0.1, 5);
  });

  test('a slow worker never builds a backlog: at most 3 windows are outstanding, the oldest are abandoned', () => {
    const t = setup();
    t.detector.addSource(t.handle);
    t.reply({ type: 'ready' });
    t.feed(15600 + 6 * 7800);
    const sent = t.posted.filter((m): m is Extract<YamnetWorkerIn, { type: 'window' }> => m.type === 'window');
    expect(sent).toHaveLength(7);
    t.reply({ type: 'scores', id: sent[0]!.id, scores: new Float32Array(521) }); // abandoned long ago → ignored
    expect(t.windows).toHaveLength(0);
    t.reply({ type: 'scores', id: sent[6]!.id, scores: new Float32Array(521) });
    expect(t.windows).toHaveLength(1);
  });

  test('init failures become an error status; per-window errors do not', () => {
    const t = setup();
    t.reply({ type: 'error', message: 'integrity check failed' });
    expect(t.statuses.at(-1)).toEqual({ state: 'error', message: 'integrity check failed' });
    t.reply({ type: 'error', id: 99, message: 'bad window' });
    expect(t.statuses.at(-1)).toEqual({ state: 'error', message: 'integrity check failed' });
  });

  test('stopping a source detaches it; close() terminates the worker and goes idle', () => {
    const t = setup();
    t.reply({ type: 'ready' });
    const stop = t.detector.addSource(t.handle);
    stop();
    t.feed(15600);
    expect(t.posted.filter((m) => m.type === 'window')).toHaveLength(0);
    t.detector.close();
    expect(t.terminated()).toBe(true);
    expect(t.statuses.at(-1)).toEqual({ state: 'idle' });
  });
});

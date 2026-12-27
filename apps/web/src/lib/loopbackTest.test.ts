import { describe, expect, test } from 'bun:test';
import type { SttEngine, SttEvent } from '@dc/engines';
import { createClipSource, parseWav16, runLoopbackTest } from './loopbackTest';

function fakeEngine(script: (emit: (ev: SttEvent) => void, source: { subscribe(cb: (f: Float32Array, s: number) => void): () => void }) => void, openError?: { code: string; message: string }): SttEngine {
  return {
    id: 'fake',
    label: 'Fake',
    configSchema: { type: 'object', properties: {} },
    capabilities: () => ({}) as never,
    async open(o) {
      if (openError) throw Object.assign(new Error(openError.message), { code: openError.code });
      const queue: SttEvent[] = [];
      let wake: (() => void) | undefined;
      let closed = false;
      const emit = (ev: SttEvent) => {
        queue.push(ev);
        wake?.();
      };
      emit({ type: 'status', state: 'live' });
      script(emit, o.source);
      return {
        events: (async function* () {
          while (!closed || queue.length) {
            if (queue.length) yield queue.shift()!;
            else await new Promise<void>((r) => (wake = r));
          }
        })(),
        async close() {
          emit({ type: 'status', state: 'closed' });
          closed = true;
          wake?.();
        },
      };
    },
  };
}

const base = { credentials: { kind: 'apiKey' as const, apiKey: 'k' }, config: {}, language: 'en-US', clip: new Float32Array(1600).fill(0.2), durationMs: 300, drainMs: 200 };

describe('runLoopbackTest', () => {
  test('feeds real-time 20 ms frames, reports connect and first-text times', async () => {
    let frames = 0;
    let firstFrameLevel = 0;
    const engine = fakeEngine((emit, source) => {
      source.subscribe((f) => {
        if (frames++ === 0) firstFrameLevel = f[0]!;
        if (frames === 5) emit({ type: 'interim', segKey: '1', text: 'hello' });
        if (frames === 8) emit({ type: 'final', segKey: '1', text: 'hello world' });
      });
    });
    const r = await runLoopbackTest({ ...base, engine });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.transcript).toBe('hello world');
      expect(r.firstTextMs!).toBeGreaterThanOrEqual(r.connectMs);
    }
    expect(firstFrameLevel).toBeCloseTo(0.2);
    // 300 ms = 15 frames; the session closes at the same instant the last frame falls due
    expect(frames).toBeGreaterThanOrEqual(14);
    expect(frames).toBeLessThanOrEqual(15);
  });

  test('a fatal engine error fails the test with its code', async () => {
    const engine = fakeEngine((emit) => emit({ type: 'error', fatal: true, message: 'bad key', code: 'auth' }));
    const r = await runLoopbackTest({ ...base, engine });
    expect(r).toEqual({ ok: false, code: 'auth', message: 'bad key' });
  });

  test('open() rejection is reported, and silence still counts as connected', async () => {
    const rejected = await runLoopbackTest({ ...base, engine: fakeEngine(() => {}, { code: 'no-credentials', message: 'x' }) });
    expect(rejected).toMatchObject({ ok: false, code: 'no-credentials' });
    const silent = await runLoopbackTest({ ...base, engine: fakeEngine(() => {}) });
    expect(silent.ok && silent.firstTextMs === undefined).toBe(true);
  });
});

describe('wav + clip source', () => {
  test('parseWav16 decodes 16 kHz mono PCM and rejects other formats', () => {
    const wav = (rate: number) => {
      const b = new ArrayBuffer(44 + 4);
      const v = new DataView(b);
      const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); v.setUint32(4, 40 + 4, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, 4, true);
      v.setInt16(44, 16384, true); v.setInt16(46, -32768, true);
      return b;
    };
    const pcm = parseWav16(wav(16000));
    expect([...pcm]).toEqual([0.5, -1]);
    expect(() => parseWav16(wav(44100))).toThrow();
  });
  test('createClipSource pads the clip with silence up to the duration', async () => {
    const src = createClipSource(new Float32Array(320).fill(1), 100);
    const seen: number[] = [];
    src.subscribe((f) => seen.push(f[0]!));
    src.start();
    await new Promise((r) => setTimeout(r, 250));
    await src.stop();
    expect(seen).toEqual([1, 0, 0, 0, 0]);
  });
});

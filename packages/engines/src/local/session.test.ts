import { describe, expect, test } from 'bun:test';
import { collect, flush } from '../testing';
import type { SttEvent } from '../types';
import { SttError } from '../errors';
import type { DecodeResult, PackRunner } from './recognizer';
import { createEnergyGate } from './energyGate';
import { LocalSession, type SpeechDetector } from './session';

const FRAME = 320;

class FakeSource {
  consumer: ((f: Float32Array, start: number) => void) | undefined;
  sample = 0;
  subscribe = (cb: (f: Float32Array, start: number) => void) => {
    this.consumer = cb;
    return () => {
      this.consumer = undefined;
    };
  };
  /** feeds `ms` of loud (speech) or silent audio */
  feed(ms: number, speech: boolean): void {
    for (let t = 0; t < ms; t += 20) {
      const f = new Float32Array(FRAME);
      if (speech) for (let i = 0; i < FRAME; i++) f[i] = 0.3 * Math.sin((2 * Math.PI * 200 * (this.sample + i)) / 16000);
      this.consumer?.(f, this.sample);
      this.sample += FRAME;
    }
  }
}

type Job = { audioMs: number; words: boolean; resolve: (r: Partial<DecodeResult>) => void; reject: (e: unknown) => void };

class FakeRunner implements PackRunner {
  variant = { pack: 'moonshine-tiny', device: 'wasm' } as const;
  ready: Promise<{ device: 'wasm'; loadMs: number; threads: number }>;
  jobs: Job[] = [];
  released = 0;
  private running = 0;
  constructor(ready?: Promise<never>) {
    this.ready = ready ?? Promise.resolve({ device: 'wasm', loadMs: 1, threads: 1 });
  }
  get pending(): number {
    return this.running;
  }
  transcribe(audio: Float32Array, _lang: string, words: boolean): Promise<DecodeResult> {
    this.running++;
    return new Promise<Partial<DecodeResult>>((resolve, reject) => this.jobs.push({ audioMs: audio.length / 16, words, resolve, reject })).then(
      (r) => ({ text: '', decodeMs: 5, ...r }),
      (e) => Promise.reject(e),
    ).finally(() => this.running--);
  }
  release(): void {
    this.released++;
  }
  /** answers the oldest job */
  answer(r: Partial<DecodeResult>): void {
    this.jobs.shift()!.resolve(r);
  }
}

const types = (events: SttEvent[]) => events.map((e) => (e.type === 'status' ? `status:${e.state}` : e.type === 'error' ? `error:${e.fatal}` : `${e.type}:${e.segKey}:${e.text}`));

const detector = (detect: SpeechDetector['detect'], ready: Promise<unknown> = Promise.resolve()): SpeechDetector => ({ ready, detect, close() {} });

describe('speech detection', () => {
  test('loud audio the detector rejects is never decoded', async () => {
    const { source, interim, session } = setup({ detector: detector(async () => false) });
    await flush();
    source.feed(3000, true);
    await session.close();
    expect(interim.jobs).toHaveLength(0);
  });

  test('speech fed while the detector still loads is decoded afterwards', async () => {
    const { promise: ready, resolve } = Promise.withResolvers<void>();
    const { source, interim, session } = setup({ detector: detector(async (f) => (await ready, f.some((x) => x !== 0)), ready) });
    source.feed(1000, true);
    source.feed(1000, false);
    await flush();
    expect(interim.jobs).toHaveLength(0);
    resolve();
    await flush();
    expect(interim.jobs.length).toBeGreaterThan(0);
    await session.close(true);
  });

  test('a failing detector falls back to the loudness gate', async () => {
    const broken = Promise.reject(new Error('no model'));
    broken.catch(() => undefined);
    const { source, interim, session } = setup({ detector: detector(async () => broken as Promise<boolean>, broken) });
    await flush();
    source.feed(1000, true);
    await flush();
    expect(interim.jobs.length).toBeGreaterThan(0);
    await session.close(true);
  });

  test('the loudness gate lets go of steady noise', () => {
    const gate = createEnergyGate();
    let seed = 1;
    const noise = () => Float32Array.from({ length: FRAME }, () => (((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1) * 0.05);
    for (let i = 0; i < 300; i++) gate(noise(), 20);
    let speech = 0;
    for (let i = 0; i < 1000; i++) if (gate(noise(), 20)) speech++;
    expect(speech).toBe(0);
  });
});

function setup(over: { interim?: FakeRunner; final?: FakeRunner; maxFinalBacklog?: number; detector?: SpeechDetector } = {}) {
  const source = new FakeSource();
  const interim = over.interim ?? new FakeRunner();
  const final = over.final ?? interim;
  const abort = new AbortController();
  const session = new LocalSession({
    source,
    language: 'de-DE',
    interim,
    final,
    wordTimestamps: true,
    signal: abort.signal,
    maxFinalBacklog: over.maxFinalBacklog,
    drainMs: 50,
    detector: over.detector,
  });
  const out = collect(session.events);
  session.start();
  return { source, interim, final, session, out, abort };
}

describe('LocalSession', () => {
  test('streams interim text, then replaces it with the re-decoded final under the same segKey', async () => {
    const interim = new FakeRunner();
    const final = new FakeRunner();
    const { source, session, out } = setup({ interim, final });
    await flush();
    source.feed(1000, true);
    expect(interim.jobs).toHaveLength(1);
    interim.answer({ text: 'guten tag' });
    await flush();
    source.feed(400, true);
    source.feed(1000, false); // ends the utterance
    expect(final.jobs).toHaveLength(1);
    expect(final.jobs[0]!.words).toBe(true);
    final.answer({ text: 'Guten Tag, Frau Müller.', chunks: [{ text: ' Guten', t0: 0.1, t1: 0.4 }] });
    await flush();
    await session.close();
    await out.done;

    const kinds = types(out.items);
    expect(kinds.slice(0, 2)).toEqual(['status:connecting', 'status:live']);
    expect(kinds.filter((k) => k.startsWith('interim'))[0]).toBe('interim:loc1:guten tag');
    expect(kinds.filter((k) => k.startsWith('final'))).toEqual(['final:loc1:Guten Tag, Frau Müller.']);
    expect(kinds.at(-1)).toBe('status:closed');
    const fin = out.items.find((e) => e.type === 'final') as Extract<SttEvent, { type: 'final' }>;
    // times are relative to the first audio sample; word times are shifted by the utterance start
    expect(fin.t0).toBeGreaterThanOrEqual(0);
    expect(fin.words?.[0]).toMatchObject({ text: 'Guten' });
    expect(fin.words![0]!.t0).toBeGreaterThanOrEqual(fin.t0! + 90);
  });

  test('interim decodes are skipped while the runner is busy; stale results do not overwrite newer ones', async () => {
    const r = new FakeRunner();
    const { source, out, session } = setup({ interim: r, final: r });
    await flush();
    source.feed(2000, true); // several interim opportunities, but the runner never answers
    expect(r.jobs).toHaveLength(1);
    r.answer({ text: 'eins' });
    await flush();
    source.feed(600, true);
    expect(r.jobs).toHaveLength(1);
    r.answer({ text: 'eins zwei' });
    await flush();
    expect(types(out.items).filter((k) => k.startsWith('interim'))).toEqual(['interim:loc1:eins', 'interim:loc1:eins zwei']);
    await session.close(true);
  });

  test('a slow final model degrades to the interim text instead of falling behind', async () => {
    const interim = new FakeRunner();
    const final = new FakeRunner();
    const { source, out, session } = setup({ interim, final, maxFinalBacklog: 1 });
    await flush();
    // utterance 1: interim shown, final decode starts and hangs
    source.feed(1000, true);
    interim.answer({ text: 'erster satz' });
    await flush();
    source.feed(900, false);
    expect(final.jobs).toHaveLength(1);
    while (interim.jobs.length) interim.answer({ text: 'erster satz' }); // late interim of utterance 1
    await flush();
    // utterance 2 ends while utterance 1's final is still running → finalised as shown, no second decode
    source.feed(1000, true);
    interim.answer({ text: 'zweiter satz' });
    await flush();
    source.feed(900, false);
    expect(final.jobs).toHaveLength(1);
    await flush();
    expect(types(out.items)).toContain('final:loc2:zweiter satz');
    final.answer({ text: 'Erster Satz.' });
    await flush();
    expect(types(out.items)).toContain('final:loc1:Erster Satz.');
    await session.close(true);
  });

  test('close flushes the running utterance and waits for its final', async () => {
    const r = new FakeRunner();
    const { source, out, session } = setup({ interim: r, final: r });
    await flush();
    source.feed(1000, true);
    r.answer({ text: 'halb' });
    await flush();
    const closing = session.close();
    await flush();
    expect(r.jobs).toHaveLength(1); // the flushed utterance's final
    r.answer({ text: 'halb fertig' });
    await closing;
    await out.done;
    expect(types(out.items).filter((k) => k.startsWith('final'))).toEqual(['final:loc1:halb fertig']);
    expect(r.released).toBe(1);
  });

  test('a model that fails to load ends the session with a fatal error', async () => {
    const failing = Promise.reject(new SttError('model-load-failed', 'boom', { fatal: true })) as Promise<never>;
    failing.catch(() => undefined);
    const r = new FakeRunner(failing);
    const { out } = setup({ interim: r, final: r });
    await out.done;
    const err = out.items.find((e) => e.type === 'error');
    expect(err).toMatchObject({ type: 'error', fatal: true, code: 'model-load-failed' });
    expect(types(out.items).at(-1)).toBe('status:closed');
  });

  test('an aborted signal tears the session down immediately', async () => {
    const r = new FakeRunner();
    const { out, abort } = setup({ interim: r, final: r });
    await flush();
    abort.abort();
    await out.done;
    expect(types(out.items).at(-1)).toBe('status:closed');
    expect(r.released).toBe(1);
  });
});

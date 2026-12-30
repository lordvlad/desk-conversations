import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { detectRuntimeEnv, type RuntimeEnv } from '@dc/core';
import type { AudioSourceHandle } from '@dc/audio';
import { collect, FakeClock, flush, statuses } from '../testing';
import type { OpenOptions, SttEvent, SttSession } from '../types';
import { createWebSpeechEngine, webSpeechEngine, webSpeechLocal } from './index';

type Res = { transcript: string; isFinal: boolean; confidence: number };

class FakeSpeechRecognition extends EventTarget {
  static instances: FakeSpeechRecognition[] = [];
  /** makes `start(track)` throw this (only when called with an argument) */
  static trackStartError: Error | undefined;
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  startArgs: unknown[][] = [];
  stopCalls = 0;
  abortCalls = 0;
  private results: Res[] = [];

  constructor() {
    super();
    FakeSpeechRecognition.instances.push(this);
  }
  start(...args: unknown[]): void {
    this.startArgs.push(args);
    if (args.length > 0 && FakeSpeechRecognition.trackStartError) throw FakeSpeechRecognition.trackStartError;
  }
  stop(): void {
    this.stopCalls++;
  }
  abort(): void {
    this.abortCalls++;
  }
  fire(type: string, props: Record<string, unknown> = {}): void {
    this.dispatchEvent(Object.assign(new Event(type), props));
  }
  /** (re)defines result `index` and dispatches a `result` event starting at it */
  say(index: number, transcript: string, isFinal = false, confidence = 0): void {
    this.results[index] = { transcript, isFinal, confidence };
    const results = this.results.map((r) => Object.assign([{ transcript: r.transcript, confidence: r.confidence }], { isFinal: r.isFinal }));
    this.fire('result', { resultIndex: index, results });
  }
  error(error: string, message?: string): void {
    this.fire('error', { error, message });
  }
}

class FakeLocalRecognition extends FakeSpeechRecognition {
  processLocally = false;
  phrases: unknown;
  static availability: string = 'available';
  static installResult: boolean | Error = true;
  static availableCalls: unknown[] = [];
  static installCalls: unknown[] = [];
  static async available(opts: unknown): Promise<string> {
    FakeLocalRecognition.availableCalls.push(opts);
    return FakeLocalRecognition.availability;
  }
  static async install(opts: unknown): Promise<boolean> {
    FakeLocalRecognition.installCalls.push(opts);
    if (FakeLocalRecognition.installResult instanceof Error) throw FakeLocalRecognition.installResult;
    if (FakeLocalRecognition.installResult) FakeLocalRecognition.availability = 'available';
    return FakeLocalRecognition.installResult;
  }
}

class FakeTrack {
  stopped = false;
  clones: FakeTrack[] = [];
  clone(): FakeTrack {
    const c = new FakeTrack();
    this.clones.push(c);
    return c;
  }
  stop(): void {
    this.stopped = true;
  }
}

const g = globalThis as Record<string, unknown>;

function install(ctor: unknown = FakeSpeechRecognition): void {
  g.SpeechRecognition = ctor;
}

function env(sr: Partial<RuntimeEnv['speechRecognition']> = {}): RuntimeEnv {
  const base = detectRuntimeEnv({});
  return { ...base, speechRecognition: { supported: true, onDevice: false, trackInput: false, phrases: false, ...sr } };
}

function source(kind: AudioSourceHandle['kind'] = 'mic', track = new FakeTrack()) {
  return { handle: { kind, track } as unknown as AudioSourceHandle, track };
}

let clock = new FakeClock();
const abort = { current: new AbortController() };

function engineWith(e: RuntimeEnv) {
  return createWebSpeechEngine({ env: () => e, now: clock.now, setTimeoutFn: clock.setTimeout, clearTimeoutFn: clock.clearTimeout });
}

async function openSession(
  e: RuntimeEnv,
  over: Partial<OpenOptions> = {},
  src = source(),
): Promise<{ session: SttSession; out: ReturnType<typeof collect<SttEvent>>; src: ReturnType<typeof source> }> {
  const session = await engineWith(e).open({
    source: src.handle,
    language: 'en-US',
    credentials: { kind: 'none' },
    signal: abort.current.signal,
    ...over,
  });
  return { session, out: collect(session.events), src };
}

const rec = (i: number): FakeSpeechRecognition => FakeSpeechRecognition.instances[i]!;
const nonStatus = (items: SttEvent[]) => items.filter((e) => e.type !== 'status');

beforeEach(() => {
  clock = new FakeClock();
  FakeSpeechRecognition.instances = [];
  FakeSpeechRecognition.trackStartError = undefined;
  FakeLocalRecognition.availability = 'available';
  FakeLocalRecognition.installResult = true;
  FakeLocalRecognition.availableCalls = [];
  FakeLocalRecognition.installCalls = [];
  abort.current = new AbortController();
  install();
});

afterEach(async () => {
  delete g.SpeechRecognition;
  delete g.webkitSpeechRecognition;
  delete g.SpeechRecognitionPhrase;
  await flush();
});

describe('capabilities', () => {
  test('track input enables guests; without it only the default mic can be used', () => {
    const e = webSpeechEngine;
    const withTrack = e.capabilities(env({ trackInput: true }));
    expect(withTrack).toMatchObject({ trackInput: true, maxConcurrentSessions: 2, streaming: true, interim: true, diarization: 'none', wordTimestamps: false, backend: 'never', auth: ['none'], languages: 'dynamic' });
    expect(withTrack.platforms).toEqual(['web', 'android', 'ios']);
    expect(e.capabilities(env({ trackInput: false }))).toMatchObject({ trackInput: false, maxConcurrentSessions: 1 });
  });

  test('offline only when processLocally is configured and the browser supports it', () => {
    const e = webSpeechEngine;
    expect(e.capabilities(env({ onDevice: true }), { processLocally: true }).offline).toBe(true);
    expect(e.capabilities(env({ onDevice: true }), { processLocally: false }).offline).toBe(false);
    expect(e.capabilities(env({ onDevice: true })).offline).toBe(false);
    expect(e.capabilities(env({ onDevice: false }), { processLocally: true }).offline).toBe(false);
  });

  test('unavailable without SpeechRecognition (Firefox)', () => {
    expect(webSpeechEngine.unavailableReason?.(env({ supported: false }))).toMatchObject({ code: 'unsupported' });
    expect(webSpeechEngine.unavailableReason?.(env({ supported: true }))).toBeUndefined();
  });

  test('identity and config schema', () => {
    expect(webSpeechEngine.id).toBe('webspeech');
    expect(webSpeechEngine.label).toBe('Web Speech API');
    expect(Object.keys(webSpeechEngine.configSchema.properties)).toEqual(['processLocally', 'useTrackInput']);
    expect(webSpeechEngine.configSchema.properties.processLocally!.default).toBe(false);
    expect(webSpeechEngine.configSchema.properties.useTrackInput!.default).toBe(true);
  });
});

describe('recognizer setup and result mapping', () => {
  test('configures a continuous, interim recognizer and reports connecting → live on start', async () => {
    const { session, out } = await openSession(env());
    expect(rec(0)).toMatchObject({ lang: 'en-US', continuous: true, interimResults: true, maxAlternatives: 1 });
    rec(0).fire('start');
    rec(0).fire('audiostart');
    await flush();
    expect(statuses(out.items)).toEqual(['connecting', 'live']);
    await session.close();
  });

  test('falls back to webkitSpeechRecognition (resolved lazily)', async () => {
    delete g.SpeechRecognition;
    g.webkitSpeechRecognition = FakeSpeechRecognition;
    const { session } = await openSession(env());
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    await session.close();
  });

  test('open() rejects when the browser has no SpeechRecognition', async () => {
    delete g.SpeechRecognition;
    await expect(openSession(env({ supported: false }))).rejects.toMatchObject({ code: 'unsupported' });
  });

  test('interim → final with stable segKeys, timestamps since open and confidence of the final', async () => {
    await clock.advance(1000);
    const { session, out } = await openSession(env());
    const r = rec(0);
    r.fire('start');
    await clock.advance(400);
    r.say(0, 'hello');
    await clock.advance(300);
    r.say(0, 'hello wor');
    await clock.advance(200);
    r.say(0, 'hello world', true, 0.93);
    await clock.advance(100);
    r.say(1, 'next one');
    await flush();
    expect(nonStatus(out.items)).toEqual([
      { type: 'interim', segKey: 'ws0-0', text: 'hello', t0: 400, t1: 400 },
      { type: 'interim', segKey: 'ws0-0', text: 'hello wor', t0: 400, t1: 700 },
      { type: 'final', segKey: 'ws0-0', text: 'hello world', t0: 400, t1: 900, confidence: 0.93 },
      { type: 'interim', segKey: 'ws0-1', text: 'next one', t0: 1000, t1: 1000 },
    ]);
    await session.close();
  });

  test('repeated identical interims, empty results and a zero confidence are not reported', async () => {
    const { session, out } = await openSession(env());
    rec(0).say(0, 'same');
    rec(0).say(0, 'same');
    rec(0).say(1, '   ');
    rec(0).say(2, 'done', true, 0);
    await flush();
    expect(nonStatus(out.items).map((e) => [e.type, 'text' in e ? e.text : ''])).toEqual([
      ['interim', 'same'],
      ['final', 'done'],
    ]);
    expect((nonStatus(out.items)[1] as { confidence?: number }).confidence).toBeUndefined();
    await session.close();
  });

  test('a result event only touches results from resultIndex on', async () => {
    const { session, out } = await openSession(env());
    rec(0).say(0, 'one', true, 0.9);
    rec(0).say(1, 'two');
    rec(0).say(1, 'two three', true, 0.8);
    await flush();
    expect(nonStatus(out.items).map((e) => (e as { segKey: string }).segKey)).toEqual(['ws0-0', 'ws0-1', 'ws0-1']);
    await session.close();
  });
});

describe('auto-restart', () => {
  test('end finalises open interims (no confidence) and restarts with a fresh recognizer after 150 ms', async () => {
    const { session, out } = await openSession(env());
    rec(0).fire('start');
    await clock.advance(5000);
    rec(0).say(0, 'unfinished');
    rec(0).fire('end');
    await flush();
    expect(nonStatus(out.items).at(-1)).toMatchObject({ type: 'final', segKey: 'ws0-0', text: 'unfinished' });
    expect(nonStatus(out.items).at(-1)).not.toHaveProperty('confidence');
    expect(statuses(out.items)).toEqual(['connecting', 'live', 'reconnecting']);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    await clock.advance(149);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    await clock.advance(1);
    expect(FakeSpeechRecognition.instances).toHaveLength(2);
    expect(rec(1)).toMatchObject({ lang: 'en-US', continuous: true });
    rec(1).fire('start');
    rec(1).say(0, 'fresh');
    await flush();
    expect(nonStatus(out.items).at(-1)).toMatchObject({ type: 'interim', segKey: 'ws1-0', text: 'fresh' });
    expect(statuses(out.items)).toEqual(['connecting', 'live', 'reconnecting', 'live']);
    await session.close();
  });

  test('quick result-less ends back off 150 → 2000 ms; a result resets it', async () => {
    const { session } = await openSession(env());
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      rec(i).fire('end'); // ends immediately without results
      delays.push(clock.pendingDelays[0]!);
      await clock.advance(clock.pendingDelays[0]!);
    }
    expect(delays).toEqual([150, 300, 600, 1200, 2000, 2000, 2000]);
    rec(7).say(0, 'finally', true, 0.9);
    rec(7).fire('end');
    expect(clock.pendingDelays).toEqual([150]);
    await clock.advance(150);
    // a long run without results also restarts quickly
    await clock.advance(5000);
    rec(8).fire('end');
    expect(clock.pendingDelays).toEqual([150]);
    await session.close();
    expect(clock.pending).toBe(0);
  });

  test('no-speech and aborted errors are ignored; the following end restarts', async () => {
    const { session, out } = await openSession(env());
    rec(0).fire('start');
    rec(0).error('no-speech');
    rec(0).error('aborted');
    await flush();
    expect(out.items.filter((e) => e.type === 'error')).toEqual([]);
    expect(clock.pending).toBe(0);
    rec(0).fire('end');
    await clock.advance(150);
    expect(FakeSpeechRecognition.instances).toHaveLength(2);
    await session.close();
  });

  test('network errors report reconnecting and restart with a growing delay, non-fatally', async () => {
    const { session, out } = await openSession(env());
    rec(0).fire('start');
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      rec(i).error('network');
      rec(i).fire('end');
      delays.push(clock.pendingDelays[0]!);
      await clock.advance(clock.pendingDelays[0]!);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
    expect(statuses(out.items).slice(0, 3)).toEqual(['connecting', 'live', 'reconnecting']);
    expect(out.items.some((e) => e.type === 'error')).toBe(false);
    rec(6).say(0, 'back', true, 0.7);
    rec(6).error('network');
    rec(6).fire('end');
    expect(clock.pendingDelays).toEqual([1000]);
    await session.close();
  });

  test('an unexpected error code is reported as non-fatal', async () => {
    const { session, out } = await openSession(env());
    rec(0).error('weird-thing', 'odd');
    await flush();
    expect(out.items.filter((e) => e.type === 'error')).toEqual([{ type: 'error', fatal: false, message: 'odd', code: 'weird-thing' }]);
    await session.close();
  });
});

describe('fatal errors', () => {
  for (const code of ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'bad-grammar']) {
    test(`${code} → error(fatal) then closed, no restart`, async () => {
      const { session, out } = await openSession(env());
      rec(0).fire('start');
      rec(0).say(0, 'partial');
      rec(0).error(code);
      rec(0).fire('end');
      await out.done;
      expect(out.items.at(-2)).toMatchObject({ type: 'error', fatal: true, code });
      expect(out.items.at(-1)).toEqual({ type: 'status', state: 'closed' });
      // the open interim was finalised before the error closed the session
      expect(out.items.some((e) => e.type === 'final' && e.text === 'partial')).toBe(true);
      expect(rec(0).abortCalls).toBe(1);
      await clock.advance(10_000);
      expect(FakeSpeechRecognition.instances).toHaveLength(1);
      expect(clock.pending).toBe(0);
      await session.close();
    });
  }
});

describe('audio input', () => {
  test('without start(track) support start() is called with no argument at all', async () => {
    const src = source();
    const { session } = await openSession(env({ trackInput: false }), {}, src);
    rec(0).fire('end');
    await clock.advance(150);
    for (const r of FakeSpeechRecognition.instances) {
      expect(r.startArgs).toEqual([[]]);
      expect(r.startArgs[0]!.length).toBe(0);
    }
    expect(src.track.clones).toHaveLength(0);
    await session.close();
  });

  test('with track input the recognizer gets a clone, never the original; each start clones and the previous clone is stopped', async () => {
    const src = source('guest');
    const { session } = await openSession(env({ trackInput: true }), {}, src);
    expect(rec(0).startArgs).toHaveLength(1);
    const first = rec(0).startArgs[0]![0];
    expect(first).toBe(src.track.clones[0]!);
    expect(first).not.toBe(src.track);
    rec(0).fire('end');
    await clock.advance(150);
    const second = rec(1).startArgs[0]![0];
    expect(second).toBe(src.track.clones[1]!);
    expect(src.track.clones[0]!.stopped).toBe(true);
    expect(src.track.clones[1]!.stopped).toBe(false);
    expect(src.track.stopped).toBe(false);
    await session.close();
    expect(src.track.clones[1]!.stopped).toBe(true);
    expect(src.track.stopped).toBe(false);
  });

  test('useTrackInput=false keeps the default microphone even where start(track) works', async () => {
    const src = source();
    const { session } = await openSession(env({ trackInput: true }), { config: { useTrackInput: false } }, src);
    expect(rec(0).startArgs).toEqual([[]]);
    expect(src.track.clones).toHaveLength(0);
    await session.close();
  });

  test('start(track) throwing TypeError falls back to start() for a mic and keeps doing so on restarts', async () => {
    FakeSpeechRecognition.trackStartError = new TypeError('Failed to execute start');
    const src = source();
    const { session, out } = await openSession(env({ trackInput: true }), {}, src);
    expect(rec(0).startArgs).toHaveLength(2);
    expect(rec(0).startArgs[0]![0]).toBe(src.track.clones[0]!);
    expect(rec(0).startArgs[1]).toEqual([]);
    expect(src.track.clones[0]!.stopped).toBe(true);
    rec(0).fire('end');
    await clock.advance(150);
    expect(rec(1).startArgs).toEqual([[]]);
    expect(src.track.clones).toHaveLength(1);
    expect(out.items.some((e) => e.type === 'error')).toBe(false);
    await session.close();
  });

  test('an InvalidStateError from start(track) falls back the same way', async () => {
    FakeSpeechRecognition.trackStartError = Object.assign(new Error('bad state'), { name: 'InvalidStateError' });
    const { session } = await openSession(env({ trackInput: true }));
    expect(rec(0).startArgs.map((a) => a.length)).toEqual([1, 0]);
    await session.close();
  });

  test('a non-mic source is never silently replaced by the default microphone', async () => {
    FakeSpeechRecognition.trackStartError = new TypeError('nope');
    const { session, out } = await openSession(env({ trackInput: true }), {}, source('tab'));
    await out.done;
    expect(out.items.some((e) => e.type === 'error' && e.fatal && e.code === 'track-input-unsupported')).toBe(true);
    expect(rec(0).startArgs.every((a) => a.length === 1)).toBe(true);
    await session.close();
    await expect(openSession(env({ trackInput: false }), {}, source('guest'))).rejects.toMatchObject({ code: 'track-input-unsupported' });
  });
});

describe('teardown', () => {
  test('close aborts the recognizer, stops the clone, finalises interims and is idempotent', async () => {
    const src = source();
    const { session, out } = await openSession(env({ trackInput: true }), {}, src);
    rec(0).fire('start');
    rec(0).say(0, 'in progress');
    await session.close();
    await session.close();
    await out.done;
    expect(rec(0).abortCalls).toBe(1);
    expect(src.track.clones[0]!.stopped).toBe(true);
    expect(out.items.slice(-2)).toEqual([
      { type: 'final', segKey: 'ws0-0', text: 'in progress', t0: 0, t1: 0 },
      { type: 'status', state: 'closed' },
    ]);
    // late events from the dead recognizer are ignored
    rec(0).say(1, 'ghost');
    rec(0).fire('end');
    await clock.advance(10_000);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });

  test('closing during the restart delay cancels the restart', async () => {
    const { session } = await openSession(env());
    rec(0).fire('end');
    expect(clock.pending).toBe(1);
    await session.close();
    expect(clock.pending).toBe(0);
    await clock.advance(5000);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
  });

  test('signal.abort closes the session', async () => {
    const { out } = await openSession(env());
    abort.current.abort();
    await out.done;
    expect(statuses(out.items)).toEqual(['connecting', 'closed']);
    expect(rec(0).abortCalls).toBe(1);
  });

  test('an already aborted signal never starts a recognizer', async () => {
    abort.current.abort();
    const { out } = await openSession(env());
    await out.done;
    expect(statuses(out.items)).toEqual(['connecting', 'closed']);
    expect(FakeSpeechRecognition.instances).toHaveLength(0);
  });
});

describe('on-device recognition', () => {
  beforeEach(() => install(FakeLocalRecognition));
  const local = { processLocally: true };
  const localEnv = () => env({ onDevice: true });
  const instance = () => FakeSpeechRecognition.instances[0] as FakeLocalRecognition;

  test('processLocally is set once the language pack is available', async () => {
    const { session } = await openSession(localEnv(), { config: local });
    expect(instance().processLocally).toBe(true);
    expect(FakeLocalRecognition.availableCalls).toEqual([{ langs: ['en-US'], processLocally: true }]);
    expect(FakeLocalRecognition.installCalls).toHaveLength(0);
    await session.close();
  });

  test('without the option the recognizer stays on the browser default (cloud)', async () => {
    const { session } = await openSession(localEnv());
    expect(instance().processLocally).toBe(false);
    expect(FakeLocalRecognition.availableCalls).toHaveLength(0);
    await session.close();
  });

  test('a downloadable pack is installed first', async () => {
    FakeLocalRecognition.availability = 'downloadable';
    const { session } = await openSession(localEnv(), { config: local });
    expect(FakeLocalRecognition.installCalls).toEqual([{ langs: ['en-US'], processLocally: true }]);
    expect(instance().processLocally).toBe(true);
    await session.close();
  });

  test('unavailable language or failed install → language-not-installed, nothing is started', async () => {
    FakeLocalRecognition.availability = 'unavailable';
    await expect(openSession(localEnv(), { config: local })).rejects.toMatchObject({ code: 'language-not-installed' });
    FakeLocalRecognition.availability = 'downloadable';
    FakeLocalRecognition.installResult = false;
    await expect(openSession(localEnv(), { config: local })).rejects.toMatchObject({ code: 'language-not-installed' });
    FakeLocalRecognition.installResult = new Error('needs gesture');
    await expect(openSession(localEnv(), { config: local })).rejects.toMatchObject({ code: 'language-not-installed' });
    expect(FakeSpeechRecognition.instances).toHaveLength(0);
  });

  test('a browser without on-device support never silently falls back to the cloud', async () => {
    install(FakeSpeechRecognition);
    await expect(openSession(env(), { config: local })).rejects.toMatchObject({ code: 'on-device-unsupported' });
  });

  test('vocabulary becomes boosted phrases when SpeechRecognitionPhrase exists; phrases-not-supported drops them on restart', async () => {
    class Phrase {
      constructor(
        readonly phrase: string,
        readonly boost: number,
      ) {}
    }
    g.SpeechRecognitionPhrase = Phrase;
    const { session } = await openSession(localEnv(), { config: local, vocabulary: ['Anna', 'Kubernetes'] });
    const phrases = instance().phrases as Phrase[];
    expect(phrases.map((p) => [p.phrase, p.boost > 0])).toEqual([['Anna', true], ['Kubernetes', true]]);
    instance().error('phrases-not-supported');
    instance().fire('end');
    await clock.advance(2000);
    expect(FakeSpeechRecognition.instances).toHaveLength(2);
    expect((FakeSpeechRecognition.instances[1] as FakeLocalRecognition).phrases).toBeUndefined();
    await session.close();
  });

  test('vocabulary is ignored where phrases are unsupported', async () => {
    const { session } = await openSession(localEnv(), { vocabulary: ['Anna'] });
    expect(instance().phrases).toBeUndefined();
    await session.close();
  });
});

describe('webSpeechLocal', () => {
  test('availability maps the browser answer and reports unsupported browsers', async () => {
    install(FakeSpeechRecognition);
    expect(await webSpeechLocal.availability('en-US')).toBe('unsupported');
    delete g.SpeechRecognition;
    expect(await webSpeechLocal.availability('en-US')).toBe('unsupported');
    install(FakeLocalRecognition);
    for (const s of ['available', 'downloadable', 'downloading', 'unavailable'] as const) {
      FakeLocalRecognition.availability = s;
      expect(await webSpeechLocal.availability('de-DE')).toBe(s);
    }
    FakeLocalRecognition.availability = 'something-new';
    expect(await webSpeechLocal.availability('de-DE')).toBe('unavailable');
    expect(FakeLocalRecognition.availableCalls.at(-1)).toEqual({ langs: ['de-DE'], processLocally: true });
  });

  test('install resolves on success and throws a typed error otherwise', async () => {
    install(FakeLocalRecognition);
    await webSpeechLocal.install('de-DE');
    expect(FakeLocalRecognition.installCalls).toEqual([{ langs: ['de-DE'], processLocally: true }]);
    FakeLocalRecognition.installResult = false;
    await expect(webSpeechLocal.install('de-DE')).rejects.toMatchObject({ code: 'language-not-installed' });
    install(FakeSpeechRecognition);
    await expect(webSpeechLocal.install('de-DE')).rejects.toMatchObject({ code: 'on-device-unsupported' });
  });
});

describe('silent-failure watchdog', () => {
  function leveled(kind: AudioSourceHandle['kind'] = 'mic') {
    const listeners = new Set<(l: { rms: number }) => void>();
    const track = new FakeTrack();
    const handle = { kind, track, ended: false, onLevel: (cb: (l: { rms: number }) => void) => (listeners.add(cb), () => void listeners.delete(cb)) } as unknown as AudioSourceHandle;
    /** `ms` of loud audio in 20 ms frames */
    const speak = (ms: number, rms = 0.1) => {
      for (let i = 0; i < ms / 20; i++) for (const cb of [...listeners]) cb({ rms });
    };
    return { src: { handle, track }, speak, listeners };
  }
  const codes = (items: SttEvent[]) => items.filter((e) => e.type === 'error').map((e) => (e as { code?: string }).code);

  test('track input that hears nothing steps down to the default microphone; a result silences the watchdog', async () => {
    const l = leveled();
    const { session, out } = await openSession(env({ trackInput: true }), {}, l.src);
    expect(rec(0).startArgs[0]).toHaveLength(1);
    rec(0).fire('audiostart');
    l.speak(4000);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    l.speak(1000);
    await flush();
    expect(rec(0).abortCalls).toBe(1);
    expect(rec(1).startArgs).toEqual([[]]);
    expect(l.src.track.clones[0]!.stopped).toBe(true);
    rec(1).fire('audiostart');
    rec(1).say(0, 'hello', true);
    l.speak(20000);
    await flush();
    expect(FakeSpeechRecognition.instances).toHaveLength(2);
    expect(codes(out.items)).toEqual([]);
    await session.close();
  });

  test('quiet audio never triggers the watchdog', async () => {
    const l = leveled();
    const { session } = await openSession(env({ trackInput: true }), {}, l.src);
    rec(0).fire('audiostart');
    l.speak(30000, 0.001);
    await flush();
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    await session.close();
  });

  test('default microphone that hears nothing: our capture is released, a notice follows, then restarts keep it', async () => {
    const l = leveled();
    let released = 0;
    const { session, out } = await openSession(env({ trackInput: false }), { releaseSource: async () => void released++ }, l.src);
    rec(0).fire('audiostart');
    l.speak(5000);
    await flush();
    expect(released).toBe(1);
    expect(rec(0).abortCalls).toBe(1);
    expect(rec(1).startArgs).toEqual([[]]);
    rec(1).fire('audiostart');
    await flush();
    expect(codes(out.items)).toEqual(['webspeech-mic-released']);
    // the notice survives later live transitions
    rec(1).fire('end');
    await clock.advance(150);
    rec(2).fire('audiostart');
    await flush();
    expect(codes(out.items)).toEqual(['webspeech-mic-released', 'webspeech-mic-released']);
    await session.close();
  });

  test('released and still nothing after repeated no-speech runs: one visible no-text explanation', async () => {
    const l = leveled();
    const { session, out } = await openSession(env({ trackInput: false }), { releaseSource: async () => {} }, l.src);
    rec(0).fire('audiostart');
    l.speak(5000);
    await flush();
    for (let i = 1; i <= 4; i++) {
      rec(i).error('no-speech');
      rec(i).fire('end');
      await clock.advance(2000);
    }
    await flush();
    expect(codes(out.items).filter((c) => c === 'webspeech-no-text')).toHaveLength(1);
    expect(out.items.every((e) => e.type !== 'error' || !e.fatal)).toBe(true);
    await session.close();
  });

  test('a mic without a release hook ends in the no-text explanation instead of silence', async () => {
    const l = leveled();
    const { session, out } = await openSession(env({ trackInput: false }), {}, l.src);
    rec(0).fire('audiostart');
    l.speak(5000);
    await flush();
    await flush();
    expect(codes(out.items)).toEqual(['webspeech-no-text']);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    await session.close();
  });

  test('a guest/tab track is never replaced by the default mic nor released: straight to the explanation', async () => {
    const l = leveled('guest');
    let released = 0;
    const { session, out } = await openSession(env({ trackInput: true }), { releaseSource: async () => void released++ }, l.src);
    rec(0).fire('audiostart');
    l.speak(5000);
    await flush();
    await flush();
    expect(codes(out.items)).toEqual(['webspeech-no-text']);
    expect(released).toBe(0);
    expect(FakeSpeechRecognition.instances).toHaveLength(1);
    expect(rec(0).startArgs.every((a) => a.length === 1)).toBe(true);
    await session.close();
  });

  test('an already released source starts straight in released mode (resume after release)', async () => {
    const l = leveled();
    (l.src.handle as unknown as { ended: boolean }).ended = true;
    const { session } = await openSession(env({ trackInput: true }), {}, l.src);
    expect(l.listeners.size).toBe(0);
    await session.close();
  });
});

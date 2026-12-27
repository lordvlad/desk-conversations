import { describe, expect, test } from 'bun:test';
import { frameDb, MIN_TURN_SAMPLES, TurnSegmenter, type TurnAction } from './turns';

const SR = 16000;
const MS = 16;

/** deterministic uniform noise in [-amp, amp] */
function noise(ms: number, amp: number, seed = 1): Float32Array {
  const out = new Float32Array(ms * MS);
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 0xffffffff) * 2 - 1) * amp;
  }
  return out;
}

function tone(ms: number, amp = 0.3, hz = 220): Float32Array {
  const out = new Float32Array(ms * MS);
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function run(seg: TurnSegmenter, signal: Float32Array, chunk = 320): TurnAction[] {
  const actions: TurnAction[] = [];
  for (let i = 0; i < signal.length; i += chunk) actions.push(...seg.push(signal.subarray(i, Math.min(signal.length, i + chunk)), i));
  return actions;
}

const kinds = (a: TurnAction[]): string[] => a.map((x) => x.kind);
const audioMs = (a: TurnAction[], turn?: number): number =>
  a.reduce((n, x) => (x.kind === 'audio' && (turn === undefined || x.turn === turn) ? n + x.pcm.length : n), 0) / MS;
const commits = (a: TurnAction[]): Extract<TurnAction, { kind: 'commit' }>[] => a.filter((x): x is Extract<TurnAction, { kind: 'commit' }> => x.kind === 'commit');

const OPTS = { silenceMs: 700, maxTurnMs: 25_000 };
const QUIET = 0.002; // ≈ -60 dBFS room noise

describe('frameDb', () => {
  test('full-scale sine is about -3 dBFS, silence is the floor', () => {
    expect(frameDb(tone(20, 1))).toBeGreaterThan(-3.5);
    expect(frameDb(tone(20, 1))).toBeLessThan(-2.5);
    expect(frameDb(new Float32Array(320))).toBeLessThan(-99);
  });
});

describe('TurnSegmenter', () => {
  test('room noise alone never opens a turn and sends nothing', () => {
    const seg = new TurnSegmenter(OPTS);
    expect(run(seg, noise(5000, QUIET))).toEqual([]);
    expect(seg.isOpen).toBe(false);
  });

  test('one utterance: start at the speech onset, pre-roll + speech + tail only, commit after silenceMs', () => {
    const seg = new TurnSegmenter(OPTS);
    const actions = run(seg, concat(noise(1000, QUIET), tone(1000), noise(2000, QUIET, 2)));
    expect(kinds(actions).filter((k) => k !== 'audio')).toEqual(['start', 'commit']);
    const start = actions.find((a) => a.kind === 'start');
    expect(start && start.kind === 'start' ? start.startSample / MS : -1).toBeGreaterThanOrEqual(1000);
    expect(start && start.kind === 'start' ? start.startSample / MS : -1).toBeLessThanOrEqual(1040);
    const [commit] = commits(actions);
    expect(commit?.reason).toBe('silence');
    expect(commit!.t0Sample / MS).toBeGreaterThanOrEqual(1000);
    expect(commit!.t1Sample / MS).toBeGreaterThanOrEqual(1980);
    expect(commit!.t1Sample / MS).toBeLessThanOrEqual(2040);
    // 300 ms pre-roll + 1000 ms speech + 200 ms tail (± one frame of VAD latency); the other 2.5 s of silence are not sent
    const ms = audioMs(actions);
    expect(ms).toBeGreaterThanOrEqual(1480);
    expect(ms).toBeLessThanOrEqual(1560);
    // the commit comes last, no audio after it
    expect(actions[actions.length - 1]?.kind).toBe('commit');
  });

  test('audio actions are copies on the source timeline', () => {
    const seg = new TurnSegmenter(OPTS);
    const signal = concat(noise(600, QUIET), tone(500), noise(900, QUIET, 3));
    const actions = run(seg, signal);
    for (const a of actions) {
      if (a.kind !== 'audio') continue;
      expect(a.startSample % 320).toBe(0);
      expect(Array.from(a.pcm.subarray(0, 8))).toEqual(Array.from(signal.subarray(a.startSample, a.startSample + 8)));
      expect(a.pcm.buffer).not.toBe(signal.buffer);
    }
  });

  test('a pause shorter than silenceMs keeps one turn and skips the middle of the pause', () => {
    const seg = new TurnSegmenter(OPTS);
    const actions = run(seg, concat(noise(800, QUIET), tone(500), noise(650, QUIET, 2), tone(500), noise(1500, QUIET, 3)));
    expect(kinds(actions).filter((k) => k !== 'audio')).toEqual(['start', 'commit']);
    // 500 ms speech, 650 ms pause of which 200 ms tail + 300 ms context are sent, 500 ms speech, 200 ms tail, 300 ms pre-roll
    const ms = audioMs(actions);
    expect(ms).toBeLessThan(300 + 500 + 650 + 500 + 200);
    expect(ms).toBeGreaterThan(300 + 500 + 500 + 200);
    // the audio just before the resumed speech is sent again as context: starts are strictly increasing and contiguous only there
    const starts = actions.filter((a): a is Extract<TurnAction, { kind: 'audio' }> => a.kind === 'audio').map((a) => a.startSample);
    for (let i = 1; i < starts.length; i++) expect(starts[i]!).toBeGreaterThan(starts[i - 1]!);
  });

  test('a short pause (shorter than the tail) loses no audio', () => {
    const seg = new TurnSegmenter(OPTS);
    const actions = run(seg, concat(noise(800, QUIET), tone(500), noise(150, QUIET, 2), tone(500), noise(1500, QUIET, 3)));
    expect(commits(actions)).toHaveLength(1);
    const audio = actions.filter((a): a is Extract<TurnAction, { kind: 'audio' }> => a.kind === 'audio');
    for (let i = 1; i < audio.length; i++) expect(audio[i]!.startSample).toBe(audio[i - 1]!.startSample + audio[i - 1]!.pcm.length);
  });

  test('two utterances separated by more than silenceMs are two turns with increasing ids', () => {
    const seg = new TurnSegmenter(OPTS);
    const actions = run(seg, concat(noise(500, QUIET), tone(600), noise(1200, QUIET, 2), tone(600), noise(1200, QUIET, 3)));
    expect(kinds(actions).filter((k) => k !== 'audio')).toEqual(['start', 'commit', 'start', 'commit']);
    expect(commits(actions).map((c) => c.turn)).toEqual([1, 2]);
    expect(commits(actions)[1]!.t0Sample).toBeGreaterThan(commits(actions)[0]!.t1Sample);
  });

  test('maxTurnMs forces a commit and the continuing speech opens the next turn', () => {
    const seg = new TurnSegmenter({ silenceMs: 700, maxTurnMs: 5000 });
    const actions = run(seg, concat(noise(500, QUIET), tone(12_000), noise(1500, QUIET, 2)));
    const cs = commits(actions);
    expect(cs.map((c) => c.reason)).toEqual(['max', 'max', 'silence']);
    expect(cs.map((c) => c.turn)).toEqual([1, 2, 3]);
    for (const c of cs.slice(0, 2)) expect((c.t1Sample - c.t0Sample) / MS).toBeGreaterThanOrEqual(4900);
    // every commit is preceded by a start of the same turn and the next turn starts right where the previous ended
    expect(kinds(actions).filter((k) => k !== 'audio')).toEqual(['start', 'commit', 'start', 'commit', 'start', 'commit']);
    expect(cs[1]!.t0Sample).toBeGreaterThanOrEqual(cs[0]!.t1Sample - 320);
    // audio is never lost at the cut: contiguous across the first two turns
    const audio = actions.filter((a): a is Extract<TurnAction, { kind: 'audio' }> => a.kind === 'audio');
    for (let i = 1; i < audio.length; i++) expect(audio[i]!.startSample).toBe(audio[i - 1]!.startSample + audio[i - 1]!.pcm.length);
  });

  test('a turn shorter than the API minimum is discarded, never committed', () => {
    const seg = new TurnSegmenter({ ...OPTS, preRollMs: 0, tailMs: 0 });
    const actions = run(seg, concat(noise(1000, QUIET), tone(60), noise(1500, QUIET, 2)));
    expect(kinds(actions).filter((k) => k !== 'audio')).toEqual(['start', 'discard']);
    expect(audioMs(actions) * MS).toBeLessThan(MIN_TURN_SAMPLES);
    expect(MIN_TURN_SAMPLES / MS).toBeGreaterThanOrEqual(100);
  });

  test('clicks shorter than the onset debounce are ignored', () => {
    const seg = new TurnSegmenter(OPTS);
    expect(run(seg, concat(noise(800, QUIET), tone(40), noise(800, QUIET, 2), tone(40), noise(800, QUIET, 3)))).toEqual([]);
  });

  test('flush commits an open turn once, discards a too-short one and is a no-op when idle', () => {
    const seg = new TurnSegmenter(OPTS);
    expect(seg.flush()).toEqual([]);
    const actions = run(seg, concat(noise(600, QUIET), tone(800)));
    expect(commits(actions)).toHaveLength(0);
    expect(seg.isOpen).toBe(true);
    const flushed = seg.flush();
    expect(kinds(flushed)).toEqual(['commit']);
    expect(commits(flushed)[0]?.reason).toBe('flush');
    expect(seg.isOpen).toBe(false);
    expect(seg.flush()).toEqual([]);

    const short = new TurnSegmenter({ ...OPTS, preRollMs: 0, tailMs: 0 });
    run(short, concat(noise(600, QUIET), tone(80)));
    expect(kinds(short.flush())).toEqual(['discard']);
  });

  test('results do not depend on the chunk size of the input', () => {
    const signal = concat(noise(700, QUIET), tone(900), noise(300, QUIET, 2), tone(400), noise(1500, QUIET, 3));
    const summary = (chunk: number) => {
      const actions = run(new TurnSegmenter(OPTS), signal, chunk);
      return { control: actions.filter((a) => a.kind !== 'audio'), ms: audioMs(actions) };
    };
    const base = summary(320);
    expect(summary(1600)).toEqual(base);
    expect(summary(777)).toEqual(base);
    expect(summary(100)).toEqual(base);
  });

  test('the noise floor adapts: quiet speech counts in a silent room but loud room noise does not', () => {
    const quietSpeech = 0.02; // ≈ -37 dBFS
    const quietRoom = new TurnSegmenter(OPTS);
    expect(commits(run(quietRoom, concat(noise(1500, QUIET), tone(800, quietSpeech), noise(1500, QUIET, 2))))).toHaveLength(1);

    const noisyRoom = new TurnSegmenter(OPTS);
    const actions = run(noisyRoom, concat(noise(1000, 0.02), noise(5000, 0.02, 2), tone(800, 0.3), noise(1500, 0.02, 3)));
    expect(noisyRoom.noiseFloorDb).toBeGreaterThan(-45);
    // the noise itself opens no turn, the loud tone on top of it does
    expect(commits(actions)).toHaveLength(1);
    const start = actions.find((a) => a.kind === 'start');
    expect(start && start.kind === 'start' ? start.startSample / MS : 0).toBeGreaterThanOrEqual(6000);
  });

  test('a noise level that jumps up is learned (no endless turn)', () => {
    const seg = new TurnSegmenter({ silenceMs: 700, maxTurnMs: 60_000 });
    const actions = run(seg, concat(noise(1500, QUIET), noise(20_000, 0.03, 2)));
    // the jump looks like speech until the 3 s noise-floor window has forgotten the quiet room; then the turn ends on its own
    const cs = commits(actions);
    expect(cs).toHaveLength(1);
    expect(cs[0]!.t1Sample / MS).toBeLessThan(12_000);
    expect(seg.isOpen).toBe(false);
  });
});

import { describe, expect, test } from 'bun:test';
import { SAMPLE_RATE, UtteranceSegmenter, type SegmenterEvent, type UtteranceInfo } from './segmenter';

const FRAME = 320;

/** Drives the segmenter with synthetic 20 ms frames: `speechAt(ms)` returns the amplitude (0 = silence). */
function run(totalMs: number, amp: (ms: number) => number, opts = {}) {
  const events: { ev: SegmenterEvent; info: UtteranceInfo }[] = [];
  const seg = new UtteranceSegmenter((ev, info) => events.push({ ev, info }), opts);
  let sample = 0;
  for (let ms = 0; ms < totalMs; ms += 20) {
    const a = amp(ms);
    const frame = new Float32Array(FRAME);
    if (a > 0) for (let i = 0; i < FRAME; i++) frame[i] = a * Math.sin((2 * Math.PI * 220 * (sample + i)) / SAMPLE_RATE);
    seg.push(frame, sample, a >= 0.05);
    sample += FRAME;
  }
  return { events, seg };
}

const of = <T extends SegmenterEvent['type']>(events: { ev: SegmenterEvent }[], type: T) =>
  events.map((e) => e.ev).filter((e): e is Extract<SegmenterEvent, { type: T }> => e.type === type);

describe('UtteranceSegmenter', () => {
  test('speech → interim requests every 500 ms, then one final once silence lasts 650 ms', () => {
    const { events } = run(4000, (ms) => (ms >= 500 && ms < 2500 ? 0.3 : 0));
    const interims = of(events, 'interim');
    const finals = of(events, 'final');
    expect(finals).toHaveLength(1);
    expect(finals[0]!.reason).toBe('silence');
    expect(interims.length).toBeGreaterThanOrEqual(3);
    expect(interims.length).toBeLessThanOrEqual(5);
    // each interim carries the whole utterance so far, growing
    for (let i = 1; i < interims.length; i++) expect(interims[i]!.audio.length).toBeGreaterThan(interims[i - 1]!.audio.length);
    expect(interims.map((e) => e.seq)).toEqual(interims.map((_, i) => i + 1));
    // pre-roll (320 ms) + 2000 ms speech + tail (240 ms); trailing silence beyond the tail is trimmed
    const ms = (finals[0]!.audio.length / SAMPLE_RATE) * 1000;
    expect(ms).toBeGreaterThan(2400);
    expect(ms).toBeLessThan(2700);
    expect(finals[0]!.t0).toBeGreaterThanOrEqual(160);
    expect(finals[0]!.t0).toBeLessThanOrEqual(220);
    expect(events.every((e) => e.info.utt === 1)).toBe(true);
  });

  test('a short burst is discarded, not decoded', () => {
    const { events } = run(2000, (ms) => (ms >= 300 && ms < 400 ? 0.4 : 0));
    expect(of(events, 'final')).toHaveLength(0);
    expect(of(events, 'discard')).toHaveLength(1);
  });

  test('a pause shorter than the end silence stays inside one utterance', () => {
    const { events } = run(4000, (ms) => (ms < 1000 || (ms >= 1400 && ms < 2400) ? 0.3 : 0));
    expect(of(events, 'final')).toHaveLength(1);
  });

  test('two utterances separated by a long pause are numbered and not mixed', () => {
    const { events } = run(6000, (ms) => (ms < 1200 || (ms >= 3000 && ms < 4200) ? 0.3 : 0));
    const finals = of(events, 'final');
    expect(finals.map((f) => f.utt)).toEqual([1, 2]);
    expect(finals[1]!.t0).toBeGreaterThan(finals[0]!.t1);
  });

  test('endless speech is cut at the quietest point and continues with overlap', () => {
    // 45 s of speech with a weak 200 ms dip (below end-silence length, above the speech threshold) at 16.4 s
    const dip = (ms: number) => ms >= 16_400 && ms < 16_600;
    const { events } = run(45_000, (ms) => (dip(ms) ? 0.06 : 0.3));
    const finals = of(events, 'final');
    expect(finals.length).toBeGreaterThanOrEqual(2);
    expect(finals[0]!.reason).toBe('max-length');
    expect(finals[0]!.t1).toBeGreaterThan(16_000);
    expect(finals[0]!.t1).toBeLessThan(16_900);
    const conts = events.filter((e) => e.ev.type === 'final' || e.ev.type === 'interim').map((e) => e.info);
    expect(conts.some((i) => i.continuation)).toBe(true);
    const second = events.find((e) => e.ev.type === 'interim' && e.info.utt === 2)!.ev as Extract<SegmenterEvent, { type: 'interim' }>;
    // the continuation re-includes 400 ms of audio before the cut
    expect(second.t0).toBeCloseTo(finals[0]!.t1 - 400, -1);
  });

  test('flush ends a running utterance', () => {
    const { events, seg } = run(1500, (ms) => (ms >= 200 ? 0.3 : 0));
    expect(of(events, 'final')).toHaveLength(0);
    seg.flush();
    const finals = of(events, 'final');
    expect(finals).toHaveLength(1);
    expect(finals[0]!.reason).toBe('flush');
  });
});

import { describe, expect, test } from 'bun:test';
import type { CertaintyState } from '../types';
import { createRetrainMonitor, type RetrainMonitor } from './monitor';

const SEC = 1000;
const MIN = 60 * SEC;

type SegOpts = { top?: string; runnerUp?: string; margin?: number; sourceExact?: boolean; id?: string };

type Harness = {
  m: RetrainMonitor;
  seg: (state: CertaintyState, o?: SegOpts) => void;
  many: (count: number, state: CertaintyState, o?: SegOpts) => void;
  levels: (from: number, to: number, speechDb: number, noiseDb: number) => void;
  now: () => number;
  advance: (ms: number) => number;
};

/** test harness: finals are recorded `gapMs` apart on a manual clock */
function harness(gapMs = 5 * SEC): Harness {
  const m = createRetrainMonitor({ now: () => clock });
  let clock = 0;
  let n = 0;
  const seg = (state: CertaintyState, o: SegOpts = {}): void => {
    clock += gapMs;
    m.recordSegment({
      id: o.id ?? `s${n++}`,
      state,
      top: o.top ?? 'A',
      margin: o.margin ?? 0.5,
      at: clock,
      ...(o.runnerUp !== undefined ? { runnerUp: o.runnerUp } : {}),
      ...(o.sourceExact !== undefined ? { sourceExact: o.sourceExact } : {}),
    });
  };
  const many = (count: number, state: CertaintyState, o: SegOpts = {}): void => {
    for (let i = 0; i < count; i++) seg(state, o);
  };
  /** per-second levels from `from` to `to` (clock ms) */
  const levels = (from: number, to: number, speechDb: number, noiseDb: number): void => {
    for (let t = from; t < to; t += SEC) m.recordLevel({ at: t, speechDb, noiseDb });
  };
  return { m, seg, many, levels, now: () => clock, advance: (ms: number) => (clock += ms) };
}

const must = <T,>(v: T | undefined): T => {
  if (v === undefined) throw new Error('expected a value');
  return v;
};

const answerNow = (m: RetrainMonitor, id: string, kind: 'now' | 'later' | 'dismissed', now: number) => m.answer(id, kind, now);

describe('trigger 1: lowRate over two consecutive windows', () => {
  test('one bad window alone never fires', () => {
    const h = harness();
    h.many(10, 'low');
    expect(h.m.evaluate(h.now())).toBeUndefined();
    expect(h.m.lastEvaluation()).toMatchObject({ lowRate: 1, bad: true, consecutiveBad: false });
  });

  test('two consecutive bad windows fire with targeted = everybody that was low', () => {
    const h = harness();
    for (let i = 0; i < 5; i++) {
      h.seg('low', { top: 'A' });
      h.seg('uncertain', { top: 'B' });
    }
    expect(h.m.evaluate(h.now())).toBeUndefined();
    for (let i = 0; i < 4; i++) {
      h.seg('low', { top: 'A' });
      h.seg('uncertain', { top: 'C' });
    }
    h.seg('low', { top: 'A' });
    h.seg('confident', { top: 'D' });
    const s = h.m.evaluate(h.now());
    expect(s).toBeDefined();
    expect(s?.trigger).toBe('lowRate');
    expect(s?.speakerIds).toEqual(['A', 'B', 'C']);
    expect(s?.cause).toBe('retrain');
    expect(s?.recommendQr).toBe(false);
    expect(s?.lowRate).toBeCloseTo(19 / 20);
    expect(h.m.lastEvaluation()?.consecutiveBad).toBe(true);
  });

  test('a single bad patch between good windows does not count', () => {
    const h = harness();
    h.many(10, 'confident');
    expect(h.m.evaluate(h.now())).toBeUndefined();
    h.many(10, 'low'); // window of 20: 0.5, newest 10: 1.0 — but the previous point was good
    expect(h.m.evaluate(h.now())).toBeUndefined();
    h.many(10, 'confident'); // window 0.5 but newest 10 are good
    expect(h.m.evaluate(h.now())).toBeUndefined();
    expect(h.m.evaluations().map((e) => [e.bad, e.consecutiveBad])).toEqual([
      [false, false],
      [true, false],
      [false, false],
    ]);
  });

  test('fresh-half guard: a bad rolling window with a recovered newest half does not fire', () => {
    const h = harness();
    h.many(10, 'low');
    expect(h.m.evaluate(h.now())).toBeUndefined();
    h.many(7, 'confident');
    h.many(3, 'low'); // newest 10: 0.3 → not bad although the window of 20 is 0.65
    expect(h.m.evaluate(h.now())).toBeUndefined();
    const last = h.m.lastEvaluation();
    expect(last?.lowRate).toBeCloseTo(0.65);
    expect(last?.newestLowRate).toBeCloseTo(0.3);
    expect(last?.bad).toBe(false);
  });

  test('below the threshold in both windows does not fire', () => {
    const h = harness();
    for (let w = 0; w < 3; w++) {
      h.many(3, 'uncertain');
      h.many(7, 'confident');
      expect(h.m.evaluate(h.now())).toBeUndefined();
    }
    expect(h.m.lastEvaluation()?.lowRate).toBeCloseTo(0.3);
  });

  test('evaluation cadence: 10 finals, or ≥ 6 finals once 5 min passed since the previous point', () => {
    const h = harness(1000);
    h.many(6, 'confident');
    h.m.evaluate(h.now());
    expect(h.m.evaluations()).toHaveLength(0); // 6 finals but not yet 5 min since the first final
    h.advance(5 * MIN);
    h.m.evaluate(h.now());
    expect(h.m.evaluations()).toHaveLength(1);
    h.many(6, 'confident');
    h.m.evaluate(h.now());
    expect(h.m.evaluations()).toHaveLength(1); // 6 finals, only seconds since the last point
    h.many(4, 'confident');
    h.m.evaluate(h.now());
    expect(h.m.evaluations()).toHaveLength(2); // 10 finals
  });

  test('a stale evaluation point (older than the rolling window) never fires', () => {
    const h = harness();
    h.many(10, 'low');
    h.m.evaluate(h.now());
    h.many(10, 'low');
    // the pair is satisfied but we only look at it much later (after a cooldown, say)
    const late = h.now() + 6 * MIN;
    expect(h.m.evaluate(late)).toBeUndefined();
  });
});

describe('trigger 2: confusedPair', () => {
  test('same unordered pair ≥ 5 times (margin < 0.2) fires and targets only that pair', () => {
    const h = harness();
    h.seg('uncertain', { top: 'A', runnerUp: 'B', margin: 0.1 });
    h.seg('uncertain', { top: 'B', runnerUp: 'A', margin: 0.05 });
    h.seg('uncertain', { top: 'A', runnerUp: 'B', margin: 0.15 });
    h.seg('uncertain', { top: 'A', runnerUp: 'C', margin: 0.1 }); // another pair
    h.seg('uncertain', { top: 'B', runnerUp: 'A', margin: 0.1 });
    expect(h.m.evaluate(h.now())).toBeUndefined(); // 4× A↔B
    h.seg('confident', { top: 'A', runnerUp: 'B', margin: 0.1 });
    const s = h.m.evaluate(h.now());
    expect(s?.trigger).toBe('confusedPair');
    expect(s?.speakerIds).toEqual(['A', 'B']);
    expect(h.m.metrics(h.now()).confusedPairs).toEqual([
      { a: 'A', b: 'B', count: 5 },
      { a: 'A', b: 'C', count: 1 },
    ]);
  });

  test('margins ≥ 0.2, missing runner-ups and the "new" hypothesis never count', () => {
    const h = harness();
    h.many(5, 'uncertain', { top: 'A', runnerUp: 'B', margin: 0.2 });
    h.many(5, 'uncertain', { top: 'A', margin: 0.05 });
    h.many(5, 'uncertain', { top: 'A', runnerUp: 'new', margin: 0.05 });
    h.many(5, 'uncertain', { top: 'A', runnerUp: 'A', margin: 0.05 });
    expect(h.m.metrics(h.now()).confusedPairs).toEqual([]);
  });

  test('five confusions spread over more than the rolling window do not fire', () => {
    const h = harness(2 * MIN);
    h.many(5, 'uncertain', { top: 'A', runnerUp: 'B', margin: 0.1 }); // 10 min of finals: only the last 2 within 5 min
    expect(h.m.evaluate(h.now())).toBeUndefined();
    expect(h.m.metrics(h.now()).confusedPairs[0]?.count).toBe(3); // at ≥ now − 5 min: 3 finals (4 and 2 min ago, now)
  });
});

describe('trigger 3: corrections', () => {
  test('3 corrections within 5 minutes fire; targeted = low speakers of the window', () => {
    const h = harness(1000);
    h.seg('uncertain', { top: 'A' });
    h.seg('confident', { top: 'B' });
    h.m.recordCorrection(100 * SEC);
    h.m.recordCorrection(200 * SEC);
    h.m.recordCorrection(300 * SEC);
    const s = h.m.evaluate(300 * SEC);
    expect(s?.trigger).toBe('corrections');
    expect(s?.speakerIds).toEqual(['A']);
    expect(h.m.metrics(300 * SEC).corrections).toBe(3);
  });

  test('the same corrections spread over 6 minutes do not fire', () => {
    const h = harness(1000);
    h.advance(350 * SEC);
    h.seg('uncertain', { top: 'A' });
    h.m.recordCorrection(0);
    h.m.recordCorrection(180 * SEC);
    h.m.recordCorrection(360 * SEC);
    expect(h.m.evaluate(360 * SEC)).toBeUndefined();
    expect(h.m.metrics(360 * SEC).corrections).toBe(2);
    h.m.recordCorrection(361 * SEC);
    expect(h.m.evaluate(361 * SEC)?.trigger).toBe('corrections'); // 180, 360, 361 are within 5 min
  });

  test('exactly 5 minutes old still counts, 5 min + 1 ms does not', () => {
    const h = harness(1000);
    h.seg('uncertain', { top: 'A' });
    h.m.recordCorrection(10 * SEC);
    h.m.recordCorrection(20 * SEC);
    h.m.recordCorrection(30 * SEC);
    expect(h.m.metrics(10 * SEC + 5 * MIN).corrections).toBe(3);
    expect(h.m.metrics(10 * SEC + 5 * MIN + 1).corrections).toBe(2);
  });
});

describe('trigger 4: newCluster', () => {
  test('a cluster with ≥ 60 s of speech fires, targeted at it only', () => {
    const h = harness();
    h.m.recordClusterSpeech('p_1', 59_999);
    h.m.recordClusterSpeech('p_2', 20_000);
    expect(h.m.evaluate(1000)).toBeUndefined();
    h.m.recordClusterSpeech('p_1', 60_000);
    const s = h.m.evaluate(2000);
    expect(s).toMatchObject({ trigger: 'newCluster', speakerIds: ['p_1'], cause: 'retrain', recommendQr: false, at: 2000 });
    expect(h.m.metrics(2000).clusterSpeech).toEqual([
      { speakerId: 'p_1', ms: 60_000 },
      { speakerId: 'p_2', ms: 20_000 },
    ]);
  });
});

describe('suggestion lifecycle', () => {
  const clusterReady = (): Harness => {
    const h = harness();
    h.m.recordClusterSpeech('p_1', 90_000);
    return h;
  };

  test('an unanswered suggestion is not emitted again', () => {
    const h = clusterReady();
    expect(h.m.evaluate(0)).toBeDefined();
    expect(h.m.evaluate(1000)).toBeUndefined();
    expect(h.m.status().pending?.trigger).toBe('newCluster');
  });

  test('"later" and "dismissed" start a 10 minute cooldown (boundary inclusive of exactly 10 min)', () => {
    for (const kind of ['later', 'dismissed'] as const) {
      const h = clusterReady();
      const s = h.m.evaluate(0);
      answerNow(h.m, s?.id ?? '', kind, 1000);
      expect(h.m.evaluate(1000 + 10 * MIN - 1)).toBeUndefined();
      expect(h.m.status().cooldownUntil).toBe(1000 + 10 * MIN);
      const again = h.m.evaluate(1000 + 10 * MIN);
      expect(again?.trigger).toBe('newCluster');
      expect(again?.id).not.toBe(s?.id);
    }
  });

  test('"now" has no cooldown and consumes the cluster / corrections evidence', () => {
    const h = clusterReady();
    h.m.recordClusterSpeech('p_2', 70_000);
    const s = h.m.evaluate(0);
    expect(s?.speakerIds).toEqual(['p_1']); // most speech first
    answerNow(h.m, s?.id ?? '', 'now', 100);
    expect(h.m.status().cooldownUntil).toBeUndefined();
    const next = h.m.evaluate(200);
    expect(next?.speakerIds).toEqual(['p_2']); // p_1 was handled, p_2 is still unenrolled
  });

  test('answers with an unknown suggestion id are ignored', () => {
    const h = clusterReady();
    const s = h.m.evaluate(0);
    h.m.answer('nope', 'dismissed', 5);
    expect(h.m.status().pending?.id).toBe(s?.id);
    expect(h.m.events()).toHaveLength(0);
  });

  test('muteSession disables everything and logs a pending suggestion as dismissed', () => {
    const h = clusterReady();
    const s = must(h.m.evaluate(0));
    h.m.muteSession();
    expect(h.m.events()).toEqual([{ suggestion: s, answer: 'dismissed', at: 0 }]);
    h.m.recordCorrection(1);
    h.m.recordCorrection(2);
    h.m.recordCorrection(3);
    h.m.recordClusterSpeech('p_9', 900_000);
    expect(h.m.evaluate(10 * MIN)).toBeUndefined();
    expect(h.m.status().muted).toBe(true);
  });

  test('events() logs answers in order for the runtime to persist', () => {
    const h = clusterReady();
    const a = must(h.m.evaluate(0));
    h.m.answer(a.id, 'later', 50);
    const b = must(h.m.evaluate(50 + 10 * MIN));
    h.m.answer(b.id, 'now', 60 + 10 * MIN);
    expect(h.m.events().map((e) => [e.suggestion.id, e.answer, e.at])).toEqual([
      [a.id, 'later', 50],
      [b.id, 'now', 60 + 10 * MIN],
    ]);
  });

  test('reset clears everything including mute, cooldown and the log', () => {
    const h = clusterReady();
    h.m.muteSession();
    h.m.reset();
    h.m.recordClusterSpeech('p_1', 90_000);
    expect(h.m.evaluate(0)?.id).toBe('rt1');
    expect(h.m.events()).toHaveLength(0);
  });
});

describe('rolling window', () => {
  test('is capped at the newest 20 finals', () => {
    const h = harness(1000);
    h.many(10, 'low');
    h.many(20, 'confident');
    const m = h.m.metrics(h.now());
    expect(m.windowSize).toBe(20);
    expect(m.lowRate).toBe(0);
  });

  test('evicts finals older than 5 minutes (boundary inclusive)', () => {
    const h = harness(1 * MIN);
    h.many(3, 'low'); // at 1, 2, 3 min
    h.many(3, 'confident'); // at 4, 5, 6 min
    // at 8 min: window keeps finals with at ≥ 3 min → 1 low + 3 confident
    expect(h.m.metrics(8 * MIN)).toMatchObject({ windowSize: 4, lowRate: 0.25 });
    expect(h.m.metrics(8 * MIN + 1).windowSize).toBe(3);
    expect(h.m.metrics(20 * MIN)).toMatchObject({ windowSize: 0, lowRate: 0 });
  });

  test('ignores source-exact segments and duplicate ids', () => {
    const h = harness();
    h.seg('low', { sourceExact: true });
    h.seg('low', { id: 'x' });
    h.seg('low', { id: 'x' });
    expect(h.m.metrics(h.now()).windowSize).toBe(1);
  });
});

describe('cause check', () => {
  const confusedNow = (h: Harness) => {
    h.many(5, 'uncertain', { top: 'A', runnerUp: 'B', margin: 0.1 });
    return h.m.evaluate(h.now());
  };

  test('a 7 dB level shift within the last 2 minutes ⇒ environment "level" for lowRate/confusedPair', () => {
    const h = harness(2 * SEC);
    h.levels(0, 330 * SEC, -30, -60);
    h.levels(330 * SEC, 370 * SEC, -37, -60);
    h.advance(370 * SEC);
    const s = confusedNow(h);
    expect(s).toMatchObject({ trigger: 'confusedPair', cause: 'environment', environment: 'level' });
  });

  test('a 15 dB noise floor rise ⇒ environment "noise"', () => {
    const h = harness(2 * SEC);
    h.levels(0, 330 * SEC, -30, -60);
    h.levels(330 * SEC, 370 * SEC, -30, -45);
    h.advance(370 * SEC);
    expect(confusedNow(h)).toMatchObject({ cause: 'environment', environment: 'noise' });
  });

  test('steady levels (or jitter below the thresholds) ⇒ retrain', () => {
    const h = harness(2 * SEC);
    h.levels(0, 330 * SEC, -30, -60);
    h.levels(330 * SEC, 370 * SEC, -34, -55); // 4 dB / 5 dB
    h.advance(370 * SEC);
    const s = confusedNow(h);
    expect(s?.cause).toBe('retrain');
    expect(s?.environment).toBeUndefined();
  });

  test('a level change older than 2 minutes is not the cause', () => {
    const h = harness(2 * SEC);
    h.levels(0, 240 * SEC, -30, -60);
    h.levels(240 * SEC, 420 * SEC, -37, -60); // shift 3 min ago
    h.advance(420 * SEC);
    expect(h.m.levels.compare(h.now())).toMatchObject({ changed: 'level' });
    expect(confusedNow(h)?.cause).toBe('retrain');
  });

  test('corrections / newCluster with a clear change ⇒ "both"', () => {
    const h = harness(2 * SEC);
    h.levels(0, 330 * SEC, -30, -60);
    h.levels(330 * SEC, 370 * SEC, -37, -60);
    h.advance(370 * SEC);
    h.m.recordClusterSpeech('p_1', 61_000);
    const s = h.m.evaluate(h.now());
    expect(s).toMatchObject({ trigger: 'newCluster', cause: 'both', environment: 'level' });
  });

  test('too little baseline data ⇒ retrain', () => {
    const h = harness(2 * SEC);
    h.levels(0, 20 * SEC, -30, -60);
    h.levels(20 * SEC, 70 * SEC, -45, -60);
    h.advance(70 * SEC);
    expect(confusedNow(h)?.cause).toBe('retrain');
  });
});

describe('effect tracking', () => {
  /** drives a real lowRate suggestion (two bad windows) and returns it */
  const suggest = (h: Harness) => {
    for (let i = 0; i < 5; i++) {
      h.seg('low', { top: 'A' });
      h.seg('uncertain', { top: 'B' });
    }
    h.m.evaluate(h.now());
    for (let i = 0; i < 5; i++) {
      h.seg('low', { top: 'A' });
      h.seg('uncertain', { top: 'B' });
    }
    const s = h.m.evaluate(h.now());
    if (!s) throw new Error('expected a suggestion');
    return s;
  };

  test('before/after are measured after 5 min and ≥ 8 new finals; improvement ⇒ helped', () => {
    const h = harness();
    const s = suggest(h);
    expect(s.lowRate).toBe(1);
    h.m.answer(s.id, 'now', h.now());
    const doneAt = h.now() + 30 * SEC;
    h.advance(30 * SEC);
    h.m.roundFinished(doneAt, ['A', 'B']);
    expect(h.m.metrics(doneAt)).toMatchObject({ lowRateBefore: 1 });
    expect(h.m.metrics(doneAt).lowRateAfter).toBeUndefined();

    h.many(7, 'confident');
    h.advance(5 * MIN);
    expect(h.m.metrics(h.now()).lowRateAfter).toBeUndefined(); // only 7 finals so far
    h.seg('confident');
    h.seg('confident');
    const after = h.m.metrics(h.now());
    expect(after).toMatchObject({ lowRateBefore: 1, lowRateAfter: 0, lastRoundHelped: true });
    expect(h.m.evaluate(h.now())?.recommendQr ?? false).toBe(false);
  });

  test('not measured before 5 minutes even with many finals', () => {
    const h = harness(1000);
    h.m.roundFinished(0, ['A']);
    h.many(12, 'confident');
    expect(h.m.metrics(h.now()).lowRateAfter).toBeUndefined();
    expect(h.m.metrics(5 * MIN).lowRateAfter).toBe(0);
  });

  test('no improvement ⇒ lastRoundHelped=false and the next suggestion for the same people recommends QR', () => {
    const h = harness();
    const s = suggest(h);
    h.m.answer(s.id, 'now', h.now());
    h.m.roundFinished(h.now(), ['A', 'B']);
    h.many(8, 'low', { top: 'A' });
    h.advance(5 * MIN);
    expect(h.m.metrics(h.now())).toMatchObject({ lowRateBefore: 1, lowRateAfter: 1, lastRoundHelped: false });
    h.advance(5 * SEC);
    for (let i = 0; i < 3; i++) {
      h.seg('uncertain', { top: 'A', runnerUp: 'B', margin: 0.05 });
      h.seg('uncertain', { top: 'B', runnerUp: 'A', margin: 0.05 });
    }
    const next = h.m.evaluate(h.now());
    expect(next?.trigger).toBe('confusedPair');
    expect(next?.speakerIds).toEqual(['A', 'B']);
    expect(next?.recommendQr).toBe(true);
  });

  test('QR is not recommended for people who were not in the failed round', () => {
    const h = harness();
    const s = suggest(h);
    h.m.answer(s.id, 'now', h.now());
    h.m.roundFinished(h.now(), ['A', 'B']);
    h.many(10, 'low', { top: 'A' });
    h.advance(5 * MIN);
    expect(h.m.metrics(h.now()).lastRoundHelped).toBe(false);
    h.m.recordClusterSpeech('p_7', 70_000);
    expect(h.m.evaluate(h.now())).toMatchObject({ trigger: 'newCluster', recommendQr: false });
  });

  test('without an accepted suggestion lowRateBefore is the rolling lowRate at round end; improvement threshold is 0.1', () => {
    const h = harness(1000);
    h.many(5, 'low');
    h.many(5, 'confident'); // 0.5
    h.m.roundFinished(h.now(), ['A']);
    expect(h.m.metrics(h.now()).lowRateBefore).toBe(0.5);
    h.many(5, 'low');
    h.many(3, 'confident'); // 5/8 after
    expect(h.m.metrics(h.now() + 5 * MIN).lowRateAfter).toBeCloseTo(5 / 8);
    expect(h.m.metrics(h.now() + 5 * MIN).lastRoundHelped).toBe(false);

    const g = harness(1000);
    g.many(5, 'low');
    g.many(5, 'confident');
    g.m.roundFinished(g.now(), ['A']);
    g.many(1, 'low');
    g.many(9, 'confident'); // 0.1 ≤ 0.5 − 0.1
    expect(g.m.metrics(g.now() + 5 * MIN)).toMatchObject({ lowRateAfter: 0.1, lastRoundHelped: true });
  });
});

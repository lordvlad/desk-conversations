import { describe, expect, test } from 'bun:test';
import { certaintyState } from '../certainty';
import type { FusionConfig, FusionDecision, SpeakerInfo } from '../speakers/contracts';
import { normalized } from '../vec';
import { stayProbability, windowEvidence } from './engine';
import { Rig, Synth } from './testkit';

/** 6 / 2 / 1 windows of speech (1.5 s windows, 0.75 s hop) */
const SIX = 5250;
const TWO = 2250;
const ONE = 1500;

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const pOf = (d: FusionDecision, id: string): number => d.debug.candidates.find((c) => c.speakerId === id)?.p ?? 0;

type Setup = {
  synth: Synth;
  rig: Rig;
  engine: Rig['engine'];
  protos: { A: Float32Array; B: Float32Array; C: Float32Array };
  stranger: () => Float32Array;
  info: (id: string) => SpeakerInfo | undefined;
};

function setup(opts: { seed?: number; config?: Partial<FusionConfig>; enrolled?: ('A' | 'B' | 'C')[]; dim?: number } = {}): Setup {
  const synth = new Synth(opts.seed ?? 1, opts.dim ?? 256);
  const protos = { A: synth.proto(), B: synth.proto(), C: synth.proto() };
  const rig = new Rig(synth, opts.config);
  const enrolled = opts.enrolled ?? ['A', 'B'];
  rig.engine.setEnrolled(enrolled.map((id) => synth.enrolled(id, protos[id])));
  const stranger = () => synth.proto();
  const info = (id: string) => rig.engine.speakers().find((s) => s.id === id);
  return { synth, rig, engine: rig.engine, protos, stranger, info };
}

describe('windowEvidence / stayProbability', () => {
  test('n_eff and tempering follow the design table', () => {
    expect(windowEvidence(0)).toEqual({ nEff: 0, temper: 0 });
    expect(windowEvidence(1)).toEqual({ nEff: 1, temper: 0.5 });
    expect(windowEvidence(2).temper).toBe(0.75);
    expect(windowEvidence(2).nEff).toBeCloseTo(1.6, 10);
    expect(windowEvidence(3).temper).toBe(1);
    expect(windowEvidence(6).nEff).toBeCloseTo(4, 10);
    expect(windowEvidence(40)).toEqual({ nEff: 6, temper: 1 });
  });

  test('stay probability: 0.95 within 150 ms, 0.45 from 4 s, log-linear in between', () => {
    expect(stayProbability(0)).toBe(0.95);
    expect(stayProbability(150)).toBe(0.95);
    expect(stayProbability(4000)).toBe(0.45);
    expect(stayProbability(60_000)).toBe(0.45);
    expect(stayProbability(Math.sqrt(150 * 4000))).toBeCloseTo(0.7, 10);
    expect(stayProbability(300)).toBeGreaterThan(stayProbability(1000));
  });
});

describe('fusion posterior', () => {
  test('sums to 1, ranks the true speaker first and exposes the evidence of each candidate', () => {
    const { rig, protos } = setup();
    const { d } = rig.say(protos.A, 0, SIX, false);
    expect(sum(d.debug.candidates.map((c) => c.p))).toBeCloseTo(1, 10);
    expect(sum(d.attribution.candidates.map((c) => c.p))).toBeCloseTo(1, 10);
    expect(d.attribution.top).toBe('A');
    expect(d.speakerId).toBe('A');
    expect(d.kind).toBe('profile');
    expect(d.state).toBe('confident');
    expect(d.windowIds).toHaveLength(6);
    const top = d.attribution.candidates[0]!;
    expect(top.evidence.windows).toBe(6);
    expect(top.evidence.profileCos).toBeGreaterThan(0.6);
    expect(d.attribution.candidates.find((c) => c.speakerId === 'B')!.evidence.profileCos!).toBeLessThan(0.3);
    expect(d.debug.candidates.map((c) => c.speakerId).sort()).toEqual(['A', 'B', 'new']);
    expect(d.debug.windows).toHaveLength(6);
    expect(Object.keys(d.debug.windows[0]!.cos).sort()).toEqual(['A', 'B']);
  });

  test('debug terms add up to the log score and the softmax of the totals is the posterior', () => {
    const { rig, protos } = setup();
    const { d } = rig.say(protos.B, 0, SIX, false);
    for (const c of d.debug.candidates) {
      const t = c.terms;
      expect(t.profile + t.provider + t.continuity + t.prior).toBeCloseTo(t.total, 10);
    }
    const totals = d.debug.candidates.map((c) => c.terms.total);
    const max = Math.max(...totals);
    const z = sum(totals.map((t) => Math.exp(t - max)));
    d.debug.candidates.forEach((c) => expect(c.p).toBeCloseTo(Math.exp(c.terms.total - max) / z, 10));
    expect(d.debug.nEff).toBeCloseTo(4, 10);
    expect(d.debug.temper).toBe(1);
  });

  test('segmentDebug returns the latest debug record; finals remember their windows', () => {
    const { rig, engine, protos } = setup();
    const { sp, d } = rig.say(protos.A, 0, SIX, true, { id: 's1' });
    expect(engine.segmentDebug('s1')).toEqual(d.debug);
    expect(engine.allSegmentDebug().map((x) => x.segmentId)).toEqual(['s1']);
    const w = engine.segmentWindows('s1');
    expect(w.map((x) => x.id)).toEqual(d.windowIds);
    expect(w[0]!.emb).toBe(sp.windows[0]!.emb);
    expect(engine.segmentWindows('nope')).toEqual([]);
  });

  test('tempering: 1–2 window segments are less certain than 6-window ones (same speaker, same noise)', () => {
    const { rig, protos } = setup({ seed: 7 });
    const noisy = { sigma: 1.6 };
    const p1 = (len: number, at: number) => {
      const sp = rig.speak(protos.A, at, at + len, noisy);
      return rig.ask(sp, false).attribution.p1;
    };
    const one = p1(ONE, 0);
    const two = p1(TWO, 20_000);
    const six = p1(SIX, 40_000);
    expect(one).toBeLessThan(two);
    expect(two).toBeLessThan(six);
    expect(one).toBeLessThan(0.97);
    const d = rig.ask(rig.speak(protos.A, 60_000, 60_000 + ONE, noisy), false);
    expect(d.debug.temper).toBe(0.5);
  });

  test('certainty state follows the thresholds exactly (inclusive) and is user-tunable', () => {
    const { rig, engine, protos } = setup();
    const sp = rig.speak(protos.A, 0, SIX);
    const base = rig.ask(sp, false, { id: 'a' });
    expect(certaintyState(base.attribution, base.debug.thresholds)).toBe(base.state);
    const { p1, margin } = base.attribution;

    engine.setThresholds({ confidentP1: p1, confidentMargin: margin, lowP1: 0.55 });
    expect(rig.ask(sp, false, { id: 'b' }).state).toBe('confident');
    engine.setThresholds({ confidentP1: p1 + 1e-9, confidentMargin: margin, lowP1: 0.55 });
    expect(rig.ask(sp, false, { id: 'c' }).state).toBe('uncertain');
    engine.setThresholds({ confidentP1: p1, confidentMargin: margin + 1e-9, lowP1: 0.55 });
    expect(rig.ask(sp, false, { id: 'd' }).state).toBe('uncertain');
    engine.setThresholds({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: p1 });
    expect(rig.ask(sp, false, { id: 'e' }).state).toBe('confident');
    engine.setThresholds({ confidentP1: 2, confidentMargin: 2, lowP1: p1 + 1e-9 });
    const low = rig.ask(sp, false, { id: 'f' });
    expect(low.state).toBe('low');
    expect(low.speakerId).toBeUndefined();
    expect(low.attribution.top).toBe('A');
    expect(engine.config.thresholds.lowP1).toBe(p1 + 1e-9);
  });

  test('an ambiguous voice (half A, half B) is neither confident nor learned', () => {
    const { rig, protos } = setup();
    const mix = normalized(protos.A.map((v, i) => v + protos.B[i]!));
    const { d } = rig.say(mix, 0, SIX, true, { sigma: 0.5 });
    expect(d.state).not.toBe('confident');
    expect(d.debug.learned).toBe(false);
  });
});

describe('provider label', () => {
  const teach = (r: Setup, rounds = 4) => {
    for (let i = 0; i < rounds; i++) {
      r.rig.say(r.protos.A, (2 * i) * 20_000, (2 * i) * 20_000 + SIX, true, { label: '0' });
      r.rig.say(r.protos.B, (2 * i + 1) * 20_000, (2 * i + 1) * 20_000 + SIX, true, { label: '1' });
    }
  };

  test('a taught label attributes a segment with zero windows; an untaught one does not', () => {
    const r = setup();
    const cold = r.rig.ask(r.rig.speak(r.protos.A, 300_000, 300_000 + SIX, { feed: false }), true, { label: '0' });
    expect(cold.kind).toBe('provider');
    expect(cold.attribution.candidates[0]!.evidence.windows).toBe(0);

    const warm = setup();
    teach(warm);
    const mass = warm.engine.debugSnapshot().cooc.mass;
    expect(mass['0']!.A).toBeGreaterThan(3.5);
    expect(mass['1']!.B).toBeGreaterThan(3.5);
    // last final was label 1 → B; a far-away label-0 segment without any window must still go to A
    const d = warm.rig.ask(warm.rig.speak(warm.protos.A, 400_000, 400_000 + SIX, { feed: false }), true, { label: '0' });
    expect(d.kind).toBe('provider');
    expect(d.attribution.top).toBe('A');
    expect(d.attribution.p1).toBeGreaterThan(0.8);
    expect(d.attribution.candidates[0]!.evidence.providerMapP).toBeGreaterThan(0.8);
    expect(d.attribution.candidates[0]!.evidence.windows).toBe(0);
    // …whereas the same query without the label is only a coin flip on the continuity prior
    const noLabel = warm.rig.ask(warm.rig.speak(warm.protos.A, 500_000, 500_000 + SIX, { feed: false }), true);
    expect(noLabel.attribution.p1).toBeLessThan(d.attribution.p1);
  });

  test('zero-window attributions never teach the label (no self-reinforcement)', () => {
    const r = setup();
    teach(r);
    const before = r.engine.debugSnapshot().cooc.mass['0']!.A!;
    r.rig.ask(r.rig.speak(r.protos.A, 400_000, 400_000 + SIX, { feed: false }), true, { label: '0' });
    expect(r.engine.debugSnapshot().cooc.mass['0']!.A).toBe(before);
  });

  test('strong embedding disagreement overrides the label', () => {
    const r = setup();
    teach(r);
    const { d } = r.rig.say(r.protos.B, 400_000, 400_000 + SIX, true, { label: '0' });
    expect(d.attribution.top).toBe('B');
    expect(d.kind).toBe('profile');
    expect(d.attribution.p1).toBeGreaterThan(0.9);
    const a = d.attribution.candidates.find((c) => c.speakerId === 'A')!;
    expect(a.evidence.providerMapP).toBeGreaterThan(0.8);
    expect(a.evidence.providerLabel).toBe('0');
  });
});

describe('turn continuity prior', () => {
  test('a short gap keeps the previous speaker, a long gap falls back to a near coin flip', () => {
    const { rig, engine, protos } = setup();
    rig.say(protos.A, 0, SIX, true);
    const q = (id: string, t0: number) => engine.attribute({ segmentId: id, sourceId: 'mic', t0, t1: t0 + 500, final: false });
    const near = q('near', SIX + 100); // 100 ms after the previous region
    const far = q('far', SIX + 10_000);
    expect(near.attribution.top).toBe('A');
    expect(near.attribution.p1).toBeGreaterThan(0.8);
    expect(near.attribution.candidates[0]!.evidence.continuity).toBeCloseTo(0.95, 10);
    expect(near.debug.continuityFrom).toBe('A');
    expect(near.debug.gapMs).toBe(100);
    expect(far.attribution.candidates.find((c) => c.speakerId === 'A')!.evidence.continuity).toBeCloseTo(0.45, 10);
    expect(far.attribution.candidates.find((c) => c.speakerId === 'B')!.evidence.continuity).toBeCloseTo(0.55, 10);
    expect(pOf(far, 'A')).toBeLessThan(pOf(near, 'A'));
    expect(far.state).not.toBe('confident');
  });

  test('continuity falls apart after a user correction of the previous segment', () => {
    const { rig, engine, protos } = setup();
    rig.say(protos.A, 0, SIX, true, { id: 'p' });
    engine.correct(['p'], 'B');
    const d = engine.attribute({ segmentId: 'x', sourceId: 'mic', t0: SIX + 50, t1: SIX + 400, final: false });
    expect(d.debug.continuityFrom).toBe('B');
    expect(d.attribution.top).toBe('B');
  });
});

describe("the 'new' hypothesis and cluster creation", () => {
  test('a stranger wins as new and a final with ≥ 2 windows at p ≥ 0.9 creates a cluster', () => {
    const { rig, engine, stranger, info } = setup();
    const created: { id: string; ordinal: number }[] = [];
    engine.on('speakerCreated', (e) => created.push(e));
    const s = stranger();
    const interim = rig.say(s, 0, SIX, false, { id: 'i' }).d;
    expect(interim.attribution.top).toBe('new');
    expect(interim.speakerId).toBeUndefined();
    expect(interim.state).toBe('low');
    expect(created).toEqual([]); // interims never create
    expect(engine.speakerIds()).toEqual(['A', 'B']);

    const { d } = rig.say(s, 20_000, 20_000 + SIX, true);
    expect(created).toEqual([{ id: 'p_1', ordinal: 1 }]);
    expect(d.createdSpeakerId).toBe('p_1');
    expect(d.speakerId).toBe('p_1');
    expect(d.kind).toBe('cluster');
    expect(d.attribution.top).toBe('p_1');
    expect(d.attribution.candidates.some((c) => c.speakerId === 'new')).toBe(false);
    const c = info('p_1')!;
    expect(c.kind).toBe('cluster');
    expect(c.ordinal).toBe(1);
    expect(c.windows).toBe(6);
    expect(c.speechMs).toBeGreaterThan(3000);
    expect(c.platt).toEqual(engine.config.defaultPlatt);
  });

  test('fewer windows than minWindowsForCluster, or p < 0.9, never create a cluster; windows wait in the pool', () => {
    const a = setup({ config: { minWindowsForCluster: 3 } });
    const s = a.stranger();
    const { d } = a.rig.say(s, 0, TWO, true);
    expect(d.attribution.top).toBe('new');
    expect(d.attribution.p1).toBeGreaterThan(0.9);
    expect(d.createdSpeakerId).toBeUndefined();
    expect(a.engine.speakerIds()).toEqual(['A', 'B']);
    expect(a.engine.debugSnapshot().pendingWindows).toBe(2);

    const b = setup({ config: { minWindowsForCluster: 1 } });
    const one = b.rig.say(b.stranger(), 0, ONE, true).d; // one tempered window: 'new' is plausible, not ≥ 0.9
    expect(pOf(one, 'new')).toBeLessThan(0.9);
    expect(one.createdSpeakerId).toBeUndefined();
    expect(b.engine.speakerIds()).toEqual(['A', 'B']);
  });

  test('with nobody known the first stranger final of ≥ 2 windows creates the first cluster', () => {
    const { rig, engine, stranger } = setup({ enrolled: [] });
    const { d } = rig.say(stranger(), 0, SIX, true);
    expect(engine.speakerIds()).toEqual(['p_1']);
    expect(d.createdSpeakerId).toBe('p_1');
  });

  test('adoptFirstClusterAs: the first cluster becomes that participant (no event), later ones are created normally', () => {
    const { rig, engine, stranger } = setup({ enrolled: [], config: { adoptFirstClusterAs: 'me' } });
    const events: string[] = [];
    engine.on('speakerCreated', (e) => events.push(e.id));
    const first = rig.say(stranger(), 0, SIX, true).d;
    expect(first.createdSpeakerId).toBe('me');
    expect(first.speakerId).toBe('me');
    expect(events).toEqual([]);
    const second = rig.say(stranger(), 20_000, 20_000 + SIX, true).d;
    expect(second.createdSpeakerId).toBe('p_1');
    expect(events).toEqual(['p_1']);
    expect(engine.speakers().map((s) => s.ordinal)).toEqual([1, 2]);
  });

  test('pending pool: single-window finals from one voice form a cluster once ≥ 4 windows in ≥ 2 regions agree', () => {
    const { rig, engine, stranger } = setup({ enrolled: [] });
    const created: string[] = [];
    engine.on('speakerCreated', (e) => created.push(e.id));
    const x = stranger();
    for (let i = 0; i < 3; i++) {
      const { d } = rig.say(x, i * 10_000, i * 10_000 + ONE, true);
      expect(d.speakerId).toBeUndefined();
      expect(d.createdSpeakerId).toBeUndefined();
    }
    expect(engine.speakerIds()).toEqual([]);
    expect(engine.debugSnapshot().pendingWindows).toBe(3);
    rig.say(x, 30_000, 30_000 + ONE, true);
    expect(created).toEqual(['p_1']);
    expect(engine.debugSnapshot().pendingWindows).toBe(0);
    const c = engine.speakers()[0]!;
    expect(c.windows).toBe(4);
    expect(c.sessionSamples).toBe(4);
  });

  test('pending pool separates two interleaved unknown voices into two clusters', () => {
    const { rig, engine, stranger } = setup({ enrolled: [] });
    const x = stranger();
    const y = stranger();
    for (let i = 0; i < 5; i++) {
      rig.say(x, i * 20_000, i * 20_000 + ONE, true);
      rig.say(y, i * 20_000 + 10_000, i * 20_000 + 10_000 + ONE, true);
    }
    const clusters = engine.speakers();
    expect(clusters).toHaveLength(2);
    const [cx, cy] = clusters;
    const cos = engine.debugSnapshot().centroidCos[cx!.id]![cy!.id]!;
    expect(cos).toBeLessThan(0.3);
  });

  test('a pending window that later matches a cluster at p ≥ 0.9 is absorbed instead of waiting', () => {
    const { rig, engine, stranger } = setup({ enrolled: [] });
    const x = stranger();
    // three lone windows wait (n = 1 < 2 for a cluster of their own)…
    for (let i = 0; i < 3; i++) rig.say(x, i * 10_000, i * 10_000 + ONE, true);
    expect(engine.debugSnapshot().pendingWindows).toBe(3);
    // …a full segment of the same voice then creates the cluster and takes them in
    rig.say(x, 100_000, 100_000 + SIX, true);
    expect(engine.speakers()).toHaveLength(1);
    expect(engine.debugSnapshot().pendingWindows).toBe(0);
    expect(engine.speakers()[0]!.windows).toBe(9);
  });

  test('clusters that converge (centroid cosine ≥ 0.8) merge into the earlier one and re-point the segments', () => {
    const { rig, engine, stranger } = setup({ enrolled: [] });
    const merged: { from: string; into: string }[] = [];
    engine.on('speakersMerged', (e) => merged.push(e));
    const x = stranger();
    const y = stranger();
    rig.say(x, 0, SIX, true, { id: 'sx' });
    rig.say(y, 20_000, 20_000 + SIX, true, { id: 'sy' });
    expect(engine.speakerIds()).toEqual(['p_1', 'p_2']);
    // a quick round credits y's voice to p_1: p_1 drifts onto y and becomes redundant with p_2
    engine.forceSpeaker('p_1');
    const forced = rig.speak(y, 40_000, 40_000 + 14 * 750 + 750);
    expect(engine.forcedSpeechMs()).toBeGreaterThan(10_000);
    const d = rig.ask(forced, true, { id: 'forced' });
    expect(d.kind).toBe('manual');
    expect(merged).toEqual([{ from: 'p_2', into: 'p_1' }]);
    expect(engine.speakerIds()).toEqual(['p_1']);
    expect(engine.attribute({ segmentId: 'sy', sourceId: 'mic', t0: 20_200, t1: 25_250, final: true }).speakerId).toBe('p_1');
    expect(engine.speakers()[0]!.segments).toBe(3);
  });
});

describe('online learning', () => {
  test('only p1 ≥ 0.9 finals update profiles: low / uncertain segments leave centroid and counters untouched', () => {
    const { rig, engine, protos, info } = setup();
    const before = info('A')!;
    const mix = normalized(protos.A.map((v, i) => v + protos.B[i]!));
    const amb = rig.say(mix, 0, SIX, true, { sigma: 0.5, label: '0' }).d;
    expect(amb.attribution.p1).toBeLessThan(0.9);
    expect(amb.debug.learned).toBe(false);
    for (const id of ['A', 'B']) {
      const s = info(id)!;
      expect(s.sessionSamples).toBe(0);
      expect(s.windows).toBe(0);
      expect(s.speechMs).toBe(0);
      expect(s.segments).toBe(0);
    }
    expect(info('A')!.centroid).toEqual(before.centroid);
    expect(engine.debugSnapshot().cooc.labels).toEqual([]);

    const ok = rig.say(protos.A, 20_000, 20_000 + SIX, true, { label: '0' }).d;
    expect(ok.attribution.p1).toBeGreaterThanOrEqual(0.9);
    expect(ok.debug.learned).toBe(true);
    const a = info('A')!;
    expect(a.sessionSamples).toBe(6);
    expect(a.windows).toBe(6);
    expect(a.segments).toBe(1);
    expect(a.speechMs).toBeGreaterThan(3000);
    expect(a.centroid).not.toEqual(before.centroid);
    expect(engine.debugSnapshot().cooc.mass['0']!.A).toBeCloseTo(ok.attribution.p1, 10);
    expect(info('B')!.sessionSamples).toBe(0);
  });

  test('learnMinP1 is configurable: even a confident segment leaves the profile alone above it', () => {
    const { rig, protos, info } = setup({ config: { learnMinP1: 1.01 } });
    const { d } = rig.say(protos.A, 0, SIX, true);
    expect(d.state).toBe('confident');
    expect(d.debug.learned).toBe(false);
    expect(info('A')!.sessionSamples).toBe(0);
  });

  test('interims never learn, consume, or create', () => {
    const { rig, engine, protos, info } = setup();
    const sp = rig.speak(protos.A, 0, SIX);
    rig.ask(sp, false, { id: 'i', label: '0' });
    rig.ask(sp, false, { id: 'i', label: '0' });
    expect(info('A')!.sessionSamples).toBe(0);
    expect(engine.debugSnapshot().cooc.labels).toEqual([]);
    const f = rig.ask(sp, true, { id: 'f' });
    expect(f.windowIds).toHaveLength(6);
  });

  test('session samples are bounded by maxSamples', () => {
    const { rig, protos, info } = setup({ config: { maxSamples: 20 } });
    for (let i = 0; i < 8; i++) rig.say(protos.A, i * 20_000, i * 20_000 + SIX, true);
    // 12 enrolled samples + anchor are protected; the session cap is max(8, 20 − 13)
    expect(info('A')!.sessionSamples).toBe(8);
  });
});

describe('interims', () => {
  test('idempotent and sticky: the provisional speaker only changes once the new top is confident', () => {
    const { rig, engine, protos } = setup();
    rig.speak(protos.A, 0, SIX);
    const first = engine.attribute({ segmentId: 's', sourceId: 'mic', t0: 200, t1: SIX, final: false });
    expect(first.speakerId).toBe('A');
    expect(engine.attribute({ segmentId: 's', sourceId: 'mic', t0: 200, t1: SIX, final: false })).toEqual(first);

    rig.speak(protos.B, 8000, 8000 + SIX);
    const toB = { segmentId: 's', sourceId: 'mic', t0: 9000, t1: 8000 + SIX, final: false };
    engine.setThresholds({ confidentP1: 0.8, confidentMargin: 1.5, lowP1: 0.55 }); // nothing is confident
    const sticky = engine.attribute(toB);
    expect(sticky.attribution.top).toBe('B');
    expect(sticky.state).toBe('uncertain');
    expect(sticky.speakerId).toBe('A');
    engine.setThresholds({ confidentP1: 0.8, confidentMargin: 0.3, lowP1: 0.55 });
    const flipped = engine.attribute(toB);
    expect(flipped.state).toBe('confident');
    expect(flipped.speakerId).toBe('B');
  });

  test('an interim arriving after the final returns the final decision', () => {
    const { rig, engine, protos } = setup();
    const { d } = rig.say(protos.A, 0, SIX, true, { id: 's' });
    const late = engine.attribute({ segmentId: 's', sourceId: 'mic', t0: 0, t1: SIX, final: false });
    expect(late).toBe(d);
  });
});

describe('consumption and window selection', () => {
  test('finals consume their windows: a second final over the same span has none', () => {
    const { rig, engine, protos } = setup();
    const sp = rig.speak(protos.A, 0, SIX);
    const f1 = rig.ask(sp, true, { id: 'f1' });
    expect(f1.windowIds).toHaveLength(6);
    const f2 = rig.ask(sp, true, { id: 'f2' });
    expect(f2.windowIds).toEqual([]);
    expect(f2.kind).toBe('provider');
    // a final is idempotent per segment id
    expect(engine.attribute({ segmentId: 'f1', sourceId: 'mic', t0: 0, t1: SIX, final: true })).toBe(f1);
  });

  test('neighbouring segments share the 1.2 s lead / 250 ms trail zone without double use', () => {
    const { rig, protos } = setup();
    const a = rig.speak(protos.A, 0, SIX);
    const b = rig.speak(protos.B, SIX + 750, SIX + 750 + SIX);
    const f1 = rig.ask(a, true);
    const f2 = rig.engine.attribute({ segmentId: 'f2', sourceId: 'mic', t0: SIX + 800, t1: SIX + 750 + SIX, final: true });
    expect(f1.windowIds.filter((id) => f2.windowIds.includes(id))).toEqual([]);
    expect(f2.windowIds).toEqual(b.windows.map((w) => w.id));
  });

  test('windows are picked by centre ∈ [t0 − 1200, t1 + 250]', () => {
    const { rig, engine, protos } = setup();
    const sp = rig.speak(protos.A, 10_000, 11_500); // one window, centre 10 750
    const ask = (t0: number, t1: number, id: string) => engine.attribute({ segmentId: id, sourceId: 'mic', t0, t1, final: false }).windowIds;
    expect(ask(11_900, 13_000, 'in-lead')).toHaveLength(1); // 11 900 − 1200 = 10 700 ≤ 10 750
    expect(ask(12_000, 13_000, 'past-lead')).toHaveLength(0);
    expect(ask(8_000, 10_500, 'in-trail')).toHaveLength(1); // 10 500 + 250 = 10 750
    expect(ask(8_000, 10_400, 'before-trail')).toHaveLength(0);
    expect(sp.windows).toHaveLength(1);
  });

  test('windows are kept for 10 minutes of audio per source', () => {
    const { rig, engine, protos } = setup();
    rig.speak(protos.A, 0, ONE);
    rig.speak(protos.A, 400_000, 400_000 + ONE);
    rig.speak(protos.A, 905_000, 905_000 + ONE);
    const q = (t0: number, id: string) => engine.attribute({ segmentId: id, sourceId: 'mic', t0, t1: t0 + 1500, final: false }).windowIds;
    expect(q(0, 'old')).toHaveLength(0);
    expect(q(400_000, 'recent')).toHaveLength(1);
  });

  test('sources are independent', () => {
    const { rig, engine, protos } = setup();
    rig.speak(protos.A, 0, SIX);
    const other = engine.attribute({ segmentId: 'o', sourceId: 'tab', t0: 0, t1: SIX, final: true });
    expect(other.windowIds).toEqual([]);
  });
});

describe('forced speaker (quick round)', () => {
  test('windows are credited to the forced speaker and segments over them are manual with p = 1', () => {
    const { rig, engine, protos, info } = setup();
    engine.forceSpeaker('B');
    const sp = rig.speak(protos.A, 0, SIX); // even a different-sounding voice is B while forced
    expect(engine.forcedSpeechMs()).toBeCloseTo((1500 + 5 * 750) * 0.95, 6);
    expect(info('B')!.sessionSamples).toBe(6);
    const d = rig.ask(sp, true, { label: '3' });
    expect(d.kind).toBe('manual');
    expect(d.speakerId).toBe('B');
    expect(d.attribution.p1).toBe(1);
    expect(d.attribution.candidates).toHaveLength(1);
    expect(d.state).toBe('confident');
    expect(d.debug.manual).toBe(true);
    expect(engine.debugSnapshot().cooc.mass['3']!.B).toBe(1);

    engine.forceSpeaker(undefined);
    expect(engine.forcedSpeechMs()).toBe(0);
    rig.speak(protos.A, 20_000, 20_000 + SIX);
    expect(info('B')!.sessionSamples).toBe(6);
  });

  test('unknown ids are ignored; changing the forced speaker restarts the counter', () => {
    const { rig, engine, protos, info } = setup();
    engine.forceSpeaker('zzz');
    rig.speak(protos.A, 0, SIX);
    expect(engine.forcedSpeechMs()).toBe(0);
    expect(info('A')!.sessionSamples).toBe(0);
    engine.forceSpeaker('A');
    rig.speak(protos.A, 20_000, 20_000 + SIX);
    expect(engine.forcedSpeechMs()).toBeGreaterThan(0);
    engine.forceSpeaker('B');
    expect(engine.forcedSpeechMs()).toBe(0);
  });
});

describe('corrections, merge, split', () => {
  test('correct(): windows move to the target (manual), leave the old speaker, label mass follows', () => {
    const { rig, engine, protos, info } = setup();
    const events: string[] = [];
    engine.on('changed', () => events.push('changed'));
    rig.say(protos.A, 0, SIX, true, { id: 's1', label: '0' });
    expect(info('A')!.sessionSamples).toBe(6);
    const bBefore = info('B')!.centroid;
    engine.correct(['s1'], 'B');
    expect(info('A')!.sessionSamples).toBe(0);
    expect(info('A')!.windows).toBe(0);
    expect(info('A')!.segments).toBe(0);
    expect(info('B')!.sessionSamples).toBe(6);
    expect(info('B')!.segments).toBe(1);
    expect(info('B')!.centroid).not.toEqual(bBefore);
    const mass = engine.debugSnapshot().cooc.mass['0']!;
    expect(mass.A).toBe(0);
    expect(mass.B).toBe(1);
    expect(engine.segmentDebug('s1')!.kind).toBe('manual');
    expect(engine.segmentDebug('s1')!.manual).toBe(true);
    expect(engine.attribute({ segmentId: 's1', sourceId: 'mic', t0: 0, t1: SIX, final: true }).speakerId).toBe('B');
    expect(events).toContain('changed');
  });

  test('correcting a segment that was never learned (low) adds its windows manually', () => {
    const { rig, engine, protos, info } = setup();
    const mix = normalized(protos.A.map((v, i) => v + protos.B[i]!));
    const { d } = rig.say(mix, 0, SIX, true, { id: 'amb', sigma: 0.5 });
    expect(d.debug.learned).toBe(false);
    engine.correct(['amb'], 'A');
    expect(info('A')!.sessionSamples).toBe(6);
    expect(engine.segmentDebug('amb')!.learned).toBe(true);
  });

  test('a correction to an unknown id creates a cluster speaker with that id and no speakerCreated event', () => {
    const { rig, engine, protos, info } = setup();
    let created = 0;
    engine.on('speakerCreated', () => created++);
    const mix = normalized(protos.A.map((v, i) => v + protos.B[i]!));
    rig.say(mix, 0, TWO, true, { id: 'g1', sigma: 0.5 }); // unresolved: nothing is created or learned
    engine.correct(['never-seen'], 'guest'); // unknown segment: nothing to create from
    expect(engine.speakerIds()).toEqual(['A', 'B']);
    engine.correct(['g1'], 'guest');
    expect(engine.speakerIds()).toEqual(['A', 'B', 'guest']);
    expect(info('guest')!.kind).toBe('cluster');
    expect(info('guest')!.sessionSamples).toBe(2);
    expect(created).toBe(0); // the participant already exists in the roster
    expect(engine.attribute({ segmentId: 'g1', sourceId: 'mic', t0: 0, t1: TWO, final: true }).speakerId).toBe('guest');
  });

  test('mergeSpeakers moves samples, label mass and segment memory; unknown / identical ids are no-ops', () => {
    const { rig, engine, stranger, info } = setup();
    let merged = 0;
    engine.on('speakersMerged', () => merged++);
    rig.say(stranger(), 0, SIX, true, { id: 'sx', label: '5' });
    expect(engine.speakerIds()).toEqual(['A', 'B', 'p_1']);
    engine.mergeSpeakers('p_1', 'A');
    expect(engine.speakerIds()).toEqual(['A', 'B']);
    expect(info('A')!.sessionSamples).toBe(6);
    expect(info('A')!.segments).toBe(1);
    expect(engine.debugSnapshot().cooc.mass['5']!.A).toBeGreaterThan(0.9);
    expect(engine.attribute({ segmentId: 'sx', sourceId: 'mic', t0: 0, t1: SIX, final: true }).speakerId).toBe('A');
    engine.mergeSpeakers('p_1', 'A');
    engine.mergeSpeakers('A', 'A');
    engine.mergeSpeakers('nobody', 'A');
    expect(engine.speakerIds()).toEqual(['A', 'B']);
    expect(merged).toBe(0); // only automatic merges are announced
  });

  test('splitOff creates a cluster from the remembered windows and takes them from the old speaker', () => {
    const { rig, engine, protos, info } = setup();
    const created: string[] = [];
    engine.on('speakerCreated', (e) => created.push(e.id));
    rig.say(protos.A, 0, SIX, true, { id: 's1' });
    rig.say(protos.A, 20_000, 20_000 + SIX, true, { id: 's2' });
    expect(info('A')!.sessionSamples).toBe(12);
    const id = engine.splitOff('A', ['s1'], 'x');
    expect(id).toBe('x');
    expect(created).toEqual([]);
    expect(info('x')!.kind).toBe('cluster');
    expect(info('x')!.sessionSamples).toBe(6);
    expect(info('x')!.windows).toBe(6);
    expect(info('A')!.windows).toBe(6);
    expect(engine.segmentDebug('s1')!.kind).toBe('manual');
    expect(engine.attribute({ segmentId: 's1', sourceId: 'mic', t0: 0, t1: SIX, final: true }).speakerId).toBe('x');
    expect(engine.attribute({ segmentId: 's2', sourceId: 'mic', t0: 20_000, t1: 20_000 + SIX, final: true }).speakerId).toBe('A');

    const auto = engine.splitOff('A', ['s2']);
    expect(auto).toBe('p_1');
    expect(created).toEqual(['p_1']);
    expect(engine.splitOff('A', ['unknown'])).toBeUndefined();
  });

  test('user-made clusters are never merged automatically', () => {
    const { rig, engine, protos } = setup();
    rig.say(protos.A, 0, SIX, true, { id: 's1' });
    rig.say(protos.A, 20_000, 20_000 + SIX, true, { id: 's2' });
    engine.splitOff('A', ['s1'], 'x');
    engine.splitOff('A', ['s2'], 'y');
    rig.say(protos.C, 40_000, 40_000 + SIX, true);
    expect(engine.speakerIds()).toEqual(expect.arrayContaining(['x', 'y']));
  });

  test('removeSpeaker drops the speaker, its label mass and detaches its segments', () => {
    const { rig, engine, protos } = setup();
    rig.say(protos.A, 0, SIX, true, { id: 's1', label: '0' });
    engine.removeSpeaker('A');
    expect(engine.speakerIds()).toEqual(['B']);
    expect(engine.debugSnapshot().cooc.labels).toEqual([]);
    expect(engine.attribute({ segmentId: 's1', sourceId: 'mic', t0: 0, t1: SIX, final: true }).speakerId).toBeUndefined();
  });

  test('setEnrolled replaces the enrolled set, keeps session adaptation of speakers that stay', () => {
    const { rig, engine, synth, protos, info } = setup();
    rig.say(protos.A, 0, SIX, true);
    const aSamples = info('A')!.sessionSamples;
    expect(aSamples).toBeGreaterThan(0);
    engine.setEnrolled([synth.enrolled('A', protos.A), synth.enrolled('C', protos.C)]);
    expect(engine.speakerIds()).toEqual(['A', 'C']);
    expect(info('A')!.sessionSamples).toBe(aSamples);
    expect(info('C')!.kind).toBe('enrolled');
    expect(info('C')!.tauAccept).toBeGreaterThan(0);
  });
});

describe('lifecycle and bounds', () => {
  test('segment memory is bounded to 800 (oldest first)', () => {
    const { engine } = setup();
    for (let i = 0; i < 900; i++) engine.attribute({ segmentId: `s${i}`, sourceId: 'mic', t0: i * 10, t1: i * 10 + 5, final: true });
    expect(engine.allSegmentDebug()).toHaveLength(800);
    expect(engine.segmentDebug('s0')).toBeUndefined();
    expect(engine.segmentDebug('s899')).toBeDefined();
  });

  test('the pending pool holds at most 200 windows', () => {
    const { rig, engine, stranger } = setup({ enrolled: [], dim: 32 });
    for (let i = 0; i < 230; i++) rig.say(stranger(), i * 5000, i * 5000 + ONE, true);
    expect(engine.debugSnapshot().pendingWindows).toBeLessThanOrEqual(200);
    expect(engine.debugSnapshot().pendingWindows).toBeGreaterThan(150);
  });

  test('pending windows expire after the pool TTL (injected clock)', () => {
    let clock = 0;
    const synth = new Synth(9, 32);
    const rig = new Rig(synth, { minWindowsForCluster: 3 }, 'mic', () => clock);
    rig.say(synth.proto(), 0, TWO, true); // two pooled windows (too few for a cluster)
    expect(rig.engine.debugSnapshot().pendingWindows).toBe(2);
    clock = 19 * 60_000;
    rig.say(synth.proto(), 20_000, 20_000 + ONE, true);
    expect(rig.engine.debugSnapshot().pendingWindows).toBe(3);
    clock = 21 * 60_000;
    rig.say(synth.proto(), 40_000, 40_000 + ONE, true);
    expect(rig.engine.debugSnapshot().pendingWindows).toBe(2); // the first two expired (> 20 min old)
  });

  test('reset clears streams, clusters and session learning but keeps config and restores the enrolled profiles', () => {
    const { rig, engine, protos, stranger, info } = setup({ config: { adoptFirstClusterAs: 'me' } });
    const pristine = info('A')!.centroid;
    engine.setThresholds({ confidentP1: 0.7, confidentMargin: 0.2, lowP1: 0.4 });
    rig.say(protos.A, 0, SIX, true, { label: '0' });
    rig.say(stranger(), 20_000, 20_000 + SIX, true);
    expect(engine.speakerIds()).toEqual(['A', 'B', 'me']);
    engine.reset();
    expect(engine.speakerIds()).toEqual(['A', 'B']);
    expect(info('A')!.sessionSamples).toBe(0);
    expect(info('A')!.centroid).toEqual(pristine);
    expect(engine.allSegmentDebug()).toEqual([]);
    expect(engine.debugSnapshot().cooc.labels).toEqual([]);
    expect(engine.debugSnapshot().pendingWindows).toBe(0);
    expect(engine.config.thresholds).toEqual({ confidentP1: 0.7, confidentMargin: 0.2, lowP1: 0.4 });
    // adoption and ordinals start over
    const again = rig.say(stranger(), 0, SIX, true).d;
    expect(again.createdSpeakerId).toBe('me');
  });

  test('dispose drops listeners and state', () => {
    const { rig, engine, protos } = setup();
    let n = 0;
    engine.on('changed', () => n++);
    engine.dispose();
    expect(engine.speakerIds()).toEqual([]);
    expect(engine.allSegmentDebug()).toEqual([]);
    rig.say(protos.A, 0, SIX, true);
    expect(n).toBe(0);
  });

  test('on() returns an unsubscribe function', () => {
    const { engine } = setup();
    let n = 0;
    const off = engine.on('changed', () => n++);
    engine.setEnrolled([]);
    off();
    engine.setEnrolled([]);
    expect(n).toBe(1);
  });
});

describe('debugSnapshot', () => {
  test('speaker list, centroid cosines and pool size', () => {
    const { engine } = setup();
    const snap = engine.debugSnapshot();
    expect(snap.speakers.map((s) => s.id)).toEqual(['A', 'B']);
    expect(snap.centroidCos['A']!['A']).toBe(1);
    expect(snap.centroidCos['A']!['B']).toBeCloseTo(snap.centroidCos['B']!['A']!, 10);
    expect(Math.abs(snap.centroidCos['A']!['B']!)).toBeLessThan(0.3);
    expect(snap.pendingWindows).toBe(0);
  });
});

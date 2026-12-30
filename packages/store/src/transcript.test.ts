import { describe, expect, test } from 'bun:test';
import type { Participant, Segment, Session, Source, SoundEvent } from '@dc/core';
import type { OpOrigin, TranscriptOp } from './ops';
import {
  createTranscriptStore,
  selectParticipants,
  selectSegments,
  selectTimelineItems,
  type TranscriptData,
} from './transcript';

const seg = (id: string, t0: number, extra: Partial<Segment> = {}): Segment => ({
  id,
  sessionId: 's1',
  sourceId: 'src1',
  attribution: 'source',
  candidates: [],
  p1: 1,
  margin: 1,
  text: id,
  t0,
  t1: t0 + 500,
  final: false,
  edited: false,
  ...extra,
});
const sound = (id: string, t0: number): SoundEvent => ({
  id,
  sessionId: 's1',
  sourceId: 'src1',
  category: 'doorbell',
  label: 'Doorbell',
  confidence: 0.9,
  t0,
  t1: t0 + 1000,
});
const person = (id: string, name = id): Participant => ({
  id,
  name,
  color: 'palette:0',
  side: 'left',
  isMe: false,
  aliases: [],
});
const session: Session = {
  id: 's1',
  title: 'Test',
  startedAt: 1_700_000_000_000,
  language: 'de-DE',
  engineId: 'webspeech',
  engineConfigRef: 'webspeech',
  presetId: 'default',
  participantIds: ['p1', 'p2'],
};
const source: Source = { id: 'src1', sessionId: 's1', kind: 'mic', label: 'Mic' };

const data = (s: TranscriptData) => ({
  session: s.session,
  participants: s.participants,
  participantOrder: s.participantOrder,
  sources: s.sources,
  segments: s.segments,
  soundEvents: s.soundEvents,
  timeline: s.timeline,
});

describe('ops', () => {
  test('append adds to segments and timeline; re-append replaces without duplicating the timeline entry', () => {
    const store = createTranscriptStore();
    const t = store.getState();
    expect(t.append(seg('a', 0, { text: 'one' }))).toBe(true);
    t.append(seg('b', 600));
    t.append(seg('a', 0, { text: 'replaced', final: true }));
    const s = store.getState();
    expect(s.timeline).toEqual([
      { kind: 'segment', id: 'a' },
      { kind: 'segment', id: 'b' },
    ]);
    expect(s.segments.a).toMatchObject({ text: 'replaced', final: true });
    expect(Object.keys(s.segments)).toEqual(['a', 'b']);
  });

  test('update merges a patch, skips undefined values and bumps rev', () => {
    const store = createTranscriptStore();
    store.getState().append(seg('a', 0, { text: 'hel', speakerId: 'p1' }));
    const rev = store.getState().rev;
    expect(store.getState().update('a', { text: 'hello', confidence: 0.8, speakerId: undefined })).toBe(true);
    expect(store.getState().segments.a).toMatchObject({ text: 'hello', confidence: 0.8, speakerId: 'p1', final: false });
    expect(store.getState().rev).toBe(rev + 1);
  });

  test('update/finalize/reattribute on unknown ids are silent no-ops', () => {
    const store = createTranscriptStore();
    const seen: TranscriptOp[] = [];
    store.getState().subscribeOps((op) => seen.push(op));
    const before = store.getState();
    expect(store.getState().update('zzz', { text: 'x' })).toBe(false);
    expect(store.getState().finalize('zzz')).toBe(false);
    expect(store.getState().reattribute(['zzz'], 'p1', 'manual')).toBe(false);
    expect(store.getState()).toBe(before);
    expect(seen).toEqual([]);
  });

  test('finalize sets final and t1', () => {
    const store = createTranscriptStore();
    store.getState().append(seg('a', 100, { t1: 100 }));
    store.getState().finalize('a', { text: 'done', t1: 2500, confidence: 0.9 });
    expect(store.getState().segments.a).toMatchObject({ final: true, t1: 2500, text: 'done', confidence: 0.9 });
    store.getState().append(seg('b', 3000, { t1: 3200 }));
    store.getState().finalize('b');
    expect(store.getState().segments.b).toMatchObject({ final: true, t1: 3200 });
  });

  test('remove drops segments from state and timeline, is announced once and ignores unknown ids', () => {
    const store = createTranscriptStore();
    const seen: TranscriptOp[] = [];
    store.getState().subscribeOps((op) => seen.push(op));
    for (const id of ['a', 'b', 'c']) store.getState().append(seg(id, 0));
    expect(store.getState().remove(['b', 'nope'])).toBe(true);
    expect(store.getState().remove(['nope'])).toBe(false);
    expect(Object.keys(store.getState().segments)).toEqual(['a', 'c']);
    expect(store.getState().timeline.map((r) => r.id)).toEqual(['a', 'c']);
    expect(store.getState().snapshot().segments.map((x) => x.id)).toEqual(['a', 'c']);
    expect(seen.filter((o) => o.op === 'remove')).toHaveLength(1);
    // a remote view applying the op ends up in the same state
    const guest = createTranscriptStore();
    for (const op of seen) guest.getState().apply(op, 'remote');
    expect(Object.keys(guest.getState().segments)).toEqual(['a', 'c']);
  });

  test('reattribute updates all ids; edited only for manual', () => {
    const store = createTranscriptStore();
    for (const id of ['a', 'b', 'c']) store.getState().append(seg(id, 0, { speakerId: 'p1' }));
    const cands = [{ speakerId: 'p2', p: 0.9, evidence: { windows: 3 } }];
    store.getState().reattribute(['a', 'b', 'missing'], 'p2', 'cluster', { candidates: cands, p1: 0.9, margin: 0.8 });
    let s = store.getState().segments;
    expect(s.a).toMatchObject({ speakerId: 'p2', attribution: 'cluster', candidates: cands, p1: 0.9, margin: 0.8, edited: false });
    expect(s.b).toMatchObject({ speakerId: 'p2', edited: false });
    expect(s.c).toMatchObject({ speakerId: 'p1', attribution: 'source' });

    store.getState().reattribute(['b', 'c'], undefined, 'manual');
    s = store.getState().segments;
    expect(s.b).toMatchObject({ speakerId: undefined, attribution: 'manual', edited: true, p1: 0.9 });
    expect(s.c).toMatchObject({ attribution: 'manual', edited: true });
    expect(s.a!.edited).toBe(false);
  });

  test('sound events share the timeline and are idempotent', () => {
    const store = createTranscriptStore();
    const t = store.getState();
    t.append(seg('a', 0));
    t.addSoundEvent(sound('e1', 700));
    t.addSoundEvent(sound('e1', 700));
    t.append(seg('b', 1500));
    expect(store.getState().timeline.map((r) => `${r.kind}:${r.id}`)).toEqual(['segment:a', 'sound:e1', 'segment:b']);
    const items = selectTimelineItems(store.getState());
    expect(items.map((i) => i.kind)).toEqual(['segment', 'sound', 'segment']);
  });

  test('participants op replaces the roster and keeps the given order', () => {
    const store = createTranscriptStore();
    store.getState().setParticipants([person('p2'), person('p1')]);
    expect(store.getState().participantOrder).toEqual(['p2', 'p1']);
    store.getState().setParticipants([person('p3'), person('p1', 'Renamed')]);
    const s = store.getState();
    expect(s.participantOrder).toEqual(['p3', 'p1']);
    expect(Object.keys(s.participants).sort()).toEqual(['p1', 'p3']);
    expect(selectParticipants(s).map((p) => p.name)).toEqual(['p3', 'Renamed']);
  });

  test('snapshot replaces everything; clear resets everything', () => {
    const store = createTranscriptStore();
    store.getState().beginSession(session, [person('p1')], [source]);
    store.getState().append(seg('old', 0));
    store.getState().apply({
      op: 'snapshot',
      session: { ...session, id: 's2' },
      segments: [seg('x', 100), seg('y', 5000)],
      soundEvents: [sound('e', 2000)],
      participants: [person('q2'), person('q1')],
    });
    let s = store.getState();
    expect(s.session?.id).toBe('s2');
    expect(Object.keys(s.segments)).toEqual(['x', 'y']);
    expect(s.sources).toEqual({});
    expect(s.participantOrder).toEqual(['q2', 'q1']);
    expect(s.timeline.map((r) => r.id)).toEqual(['x', 'e', 'y']);

    store.getState().clear();
    s = store.getState();
    expect(data(s)).toEqual({
      session: undefined,
      participants: {},
      participantOrder: [],
      sources: {},
      segments: {},
      soundEvents: {},
      timeline: [],
    });
    expect(s.rev).toBeGreaterThan(0);
  });
});

describe('session lifecycle', () => {
  test('beginSession clears then sets; addSource; endSession stamps endedAt', () => {
    const store = createTranscriptStore();
    store.getState().append(seg('stale', 0));
    store.getState().beginSession(session, [person('p2'), person('p1')], [source]);
    let s = store.getState();
    expect(s.segments).toEqual({});
    expect(s.timeline).toEqual([]);
    expect(s.session).toEqual(session);
    expect(s.participantOrder).toEqual(['p2', 'p1']);
    expect(s.sources.src1).toEqual(source);
    store.getState().addSource({ id: 'src2', sessionId: 's1', kind: 'tab', label: 'Tab' });
    expect(Object.keys(store.getState().sources)).toEqual(['src1', 'src2']);
    store.getState().endSession(1234);
    s = store.getState();
    expect(s.session?.endedAt).toBe(1234);
    expect(session.endedAt).toBeUndefined();
  });

  test('rev increases on every change', () => {
    const store = createTranscriptStore();
    const revs = [store.getState().rev];
    store.getState().beginSession(session);
    revs.push(store.getState().rev);
    store.getState().append(seg('a', 0));
    revs.push(store.getState().rev);
    store.getState().addSource(source);
    revs.push(store.getState().rev);
    store.getState().clear();
    revs.push(store.getState().rev);
    for (let i = 1; i < revs.length; i++) expect(revs[i]!).toBeGreaterThan(revs[i - 1]!);
  });
});

describe('subscribeOps', () => {
  test('runs after the commit, in apply order, with the origin', () => {
    const store = createTranscriptStore();
    const log: { op: string; origin: OpOrigin; hasSegment: boolean }[] = [];
    const unsub = store.getState().subscribeOps((op, origin) => {
      log.push({ op: op.op, origin, hasSegment: 'a' in store.getState().segments });
    });
    store.getState().append(seg('a', 0));
    store.getState().apply({ op: 'update', id: 'a', patch: { text: 'remote' } }, 'remote');
    store.getState().finalize('a');
    expect(log).toEqual([
      { op: 'append', origin: 'local', hasSegment: true },
      { op: 'update', origin: 'remote', hasSegment: true },
      { op: 'finalize', origin: 'local', hasSegment: true },
    ]);
    unsub();
    store.getState().update('a', { text: 'x' });
    expect(log).toHaveLength(3);
  });

  test('an op applied from inside a listener is delivered to all listeners after the triggering op', () => {
    const store = createTranscriptStore();
    const first: string[] = [];
    const second: string[] = [];
    store.getState().subscribeOps((op) => {
      first.push(op.op);
      if (op.op === 'append') store.getState().finalize(op.segment.id);
    });
    store.getState().subscribeOps((op) => second.push(op.op));
    store.getState().append(seg('a', 0));
    expect(first).toEqual(['append', 'finalize']);
    expect(second).toEqual(['append', 'finalize']);
    expect(store.getState().segments.a!.final).toBe(true);
  });

  test('a listener may unsubscribe itself, and a throwing listener does not affect others or the caller', () => {
    const errors: unknown[] = [];
    const store = createTranscriptStore({ onListenerError: (e) => errors.push(e) });
    const seen: string[] = [];
    const unsub = store.getState().subscribeOps((op) => {
      seen.push(op.op);
      unsub();
    });
    store.getState().subscribeOps(() => {
      throw new Error('boom');
    });
    const after: string[] = [];
    store.getState().subscribeOps((op) => after.push(op.op));
    expect(store.getState().append(seg('a', 0))).toBe(true);
    store.getState().update('a', { text: 'x' });
    expect(seen).toEqual(['append']);
    expect(after).toEqual(['append', 'update']);
    expect(errors).toHaveLength(2);
  });
});

describe('snapshot() and replay', () => {
  function build() {
    const log: [TranscriptOp, OpOrigin][] = [];
    const store = createTranscriptStore();
    store.getState().subscribeOps((op, origin) => log.push([op, origin]));
    store.getState().beginSession(session, [person('p1'), person('p2')], [source]);
    const t = store.getState();
    t.setParticipants([person('p1'), person('p2')]);
    t.append(seg('a', 0, { text: 'hal' }));
    t.update('a', { text: 'hallo' });
    t.finalize('a', { t1: 900 });
    t.addSoundEvent(sound('e1', 1000));
    t.append(seg('b', 2000, { speakerId: 'p1' }));
    t.append(seg('c', 3000));
    t.reattribute(['b', 'c'], 'p2', 'manual', { p1: 1, margin: 1 });
    t.append(seg('b', 2000, { speakerId: 'p2', text: 'bee', final: true }));
    t.finalize('c');
    return { store, log };
  }

  test('replaying the op log into a fresh store gives identical data', () => {
    const { store, log } = build();
    const replica = createTranscriptStore();
    // session and sources are not ops; they arrive via beginSession / snapshot
    replica.getState().beginSession(session, [], [source]);
    for (const [op, origin] of log) replica.getState().apply(op, origin);
    expect(data(replica.getState())).toEqual(data(store.getState()));
  });

  test('applying snapshot() to a fresh store reproduces the state', () => {
    const { store } = build();
    const snap = store.getState().snapshot();
    expect(snap.op).toBe('snapshot');
    const replica = createTranscriptStore();
    replica.getState().apply(snap, 'remote');
    expect(data(replica.getState())).toEqual(data(store.getState()));
    // and survives the JSON data channel
    const viaJson = createTranscriptStore();
    viaJson.getState().apply(JSON.parse(JSON.stringify(snap)), 'remote');
    expect(data(viaJson.getState()).segments).toEqual(data(store.getState()).segments);
  });
});

describe('selectors', () => {
  test('selectSegments follows timeline order and is memoised by rev', () => {
    const store = createTranscriptStore();
    store.getState().append(seg('late', 5000));
    store.getState().append(seg('early', 0));
    store.getState().addSoundEvent(sound('e', 10));
    const first = selectSegments(store.getState());
    expect(first.map((s) => s.id)).toEqual(['late', 'early']);
    expect(selectSegments(store.getState())).toBe(first);
    store.getState().update('late', { text: 'changed' });
    const second = selectSegments(store.getState());
    expect(second).not.toBe(first);
    expect(second[0]!.text).toBe('changed');
  });

  test('selectParticipants is stable between unrelated changes', () => {
    const store = createTranscriptStore();
    store.getState().setParticipants([person('p1')]);
    const a = selectParticipants(store.getState());
    store.getState().append(seg('x', 0));
    expect(selectParticipants(store.getState())).toBe(a);
  });
});

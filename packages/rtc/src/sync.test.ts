import { describe, expect, test } from 'bun:test';
import type { Participant, Segment, Session, SoundEvent } from '@dc/core';
import { createTranscriptStore, type TranscriptOp } from '@dc/store';
import { GuestTranscriptSync } from './sync';
import type { HostToGuest } from './wire';

const session: Session = {
  id: 's1',
  title: 't',
  startedAt: 1_000_000,
  language: 'en-US',
  engineId: 'e',
  engineConfigRef: 'e',
  presetId: 'p',
  participantIds: [],
};
const person = (id: string): Participant => ({ id, name: id, color: '#112233', side: 'left', isMe: false, aliases: [] });
const seg = (id: string, t0: number, text = id): Segment => ({
  id,
  sessionId: 's1',
  sourceId: 'src',
  speakerId: 'a',
  attribution: 'source',
  candidates: [],
  p1: 1,
  margin: 1,
  text,
  t0,
  t1: t0 + 400,
  final: false,
  edited: false,
});
const sound = (id: string, t0: number): SoundEvent => ({ id, sessionId: 's1', sourceId: 'src', category: 'doorbell', label: 'Doorbell', confidence: 0.9, t0, t1: t0 + 500 });

/** Delivers host messages to a guest store exactly like GuestClient does (through JSON, as on the data channel). */
function wire(mode: Parameters<typeof makeHost>[0] = 'whole') {
  return makeHost(mode);
}
function makeHost(mode: 'whole' | 'fromJoin' | 'nothing') {
  const host = createTranscriptStore();
  host.getState().beginSession(session, [person('a'), person('b')], []);
  let clock = 0;
  const guests = new Map<string, ReturnType<typeof createTranscriptStore>>();
  const log: HostToGuest[] = [];
  const sync = new GuestTranscriptSync(
    host,
    (id, msg) => {
      const wireMsg = JSON.parse(JSON.stringify(msg)) as HostToGuest;
      log.push(wireMsg);
      const store = guests.get(id);
      if (!store) return;
      if (wireMsg.t === 'ops') for (const op of wireMsg.ops) store.getState().apply(op, 'remote');
      if (wireMsg.t === 'sharingDisabled') store.getState().apply({ op: 'clear' }, 'remote');
    },
    mode,
    () => clock,
  );
  const join = (id: string) => {
    guests.set(id, createTranscriptStore());
    sync.addGuest(id);
    return guests.get(id)!;
  };
  return { host, sync, join, log, setClock: (t: number) => (clock = t) };
}

const view = (s: ReturnType<typeof createTranscriptStore>) => {
  const st = s.getState();
  return {
    segments: st.timeline.flatMap((r) => (r.kind === 'segment' ? [st.segments[r.id]] : [])),
    sounds: st.timeline.flatMap((r) => (r.kind === 'sound' ? [st.soundEvents[r.id]] : [])),
    participants: st.participantOrder.map((id) => st.participants[id]),
  };
};

describe('guest transcript sync', () => {
  test('a guest joining mid-session gets a snapshot, then converges through every op type', () => {
    const { host, join } = wire('whole');
    const h = host.getState();
    h.append(seg('s1', 100, 'hel'));
    h.update('s1', { text: 'hello' });
    h.finalize('s1', { text: 'hello there', t1: 900 });
    h.addSoundEvent(sound('e1', 1000));
    h.append(seg('s2', 1200, 'second'));

    const guest = join('guest');
    expect(view(guest)).toEqual(view(host));
    expect(guest.getState().session?.id).toBe('s1');

    h.update('s2', { text: 'second line' });
    h.finalize('s2');
    h.reattribute(['s1', 's2'], 'b', 'manual', { p1: 1, margin: 1 });
    h.setParticipants([person('a'), { ...person('b'), name: 'Bea' }, person('g_1')]);
    h.append(seg('s3', 3000));
    h.addSoundEvent(sound('e2', 3100));
    expect(view(guest)).toEqual(view(host));
    expect(guest.getState().segments.s1!.speakerId).toBe('b');
    expect(guest.getState().participants.b!.name).toBe('Bea');
  });

  test('randomised op streams converge for guests joining at different times', () => {
    const { host, join } = wire('whole');
    const h = host.getState();
    let seed = 42;
    const rnd = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n);
    const ids: string[] = [];
    const guests: ReturnType<typeof join>[] = [];
    for (let i = 0; i < 300; i++) {
      if (i % 60 === 0) guests.push(join(`g${i}`));
      const r = rnd(5);
      if (r === 0 || ids.length === 0) {
        const id = `x${i}`;
        ids.push(id);
        h.append(seg(id, i * 50));
      } else if (r === 1) h.update(ids[rnd(ids.length)]!, { text: `t${i}` });
      else if (r === 2) h.finalize(ids[rnd(ids.length)]!, { text: `f${i}` });
      else if (r === 3) h.reattribute([ids[rnd(ids.length)]!], rnd(2) ? 'a' : 'b', 'manual');
      else h.addSoundEvent(sound(`snd${i}`, i * 50));
    }
    for (const g of guests) expect(view(g)).toEqual(view(host));
  });

  test('turning sharing off clears the guest view at once; turning it on again re-sends a full snapshot', () => {
    const { host, join, sync, log } = wire('whole');
    host.getState().append(seg('s1', 0));
    const guest = join('guest');
    expect(guest.getState().timeline).toHaveLength(1);

    sync.setMode('nothing');
    expect(log.at(-1)).toEqual({ t: 'sharingDisabled' });
    expect(guest.getState().timeline).toHaveLength(0);

    // nothing is forwarded while off
    const before = log.length;
    host.getState().append(seg('s2', 500));
    host.getState().update('s2', { text: 'x' });
    expect(log.length).toBe(before);
    expect(guest.getState().timeline).toHaveLength(0);

    sync.setMode('whole');
    expect(view(guest)).toEqual(view(host));
    expect(view(guest).segments).toHaveLength(2);
    host.getState().finalize('s2');
    expect(view(guest)).toEqual(view(host));
  });

  test('"from their join time" only snapshots later segments, and keeps that boundary when sharing is re-enabled', () => {
    const { host, join, sync, setClock } = wire('fromJoin');
    host.getState().append(seg('old', 100));
    host.getState().addSoundEvent(sound('oldsound', 200));
    setClock(5000);
    const guest = join('late');
    expect(view(guest).segments).toHaveLength(0);
    expect(view(guest).sounds).toHaveLength(0);
    expect(view(guest).participants).toHaveLength(2);

    host.getState().append(seg('new', 5200));
    host.getState().finalize('new');
    expect(view(guest).segments.map((s) => s!.id)).toEqual(['new']);

    sync.setMode('nothing');
    setClock(9000);
    sync.setMode('fromJoin');
    expect(view(guest).segments.map((s) => s!.id)).toEqual(['new']);
    sync.setMode('whole');
    expect(view(guest).segments.map((s) => s!.id)).toEqual(['old', 'new']);
  });

  test('a rejoining guest keeps the original join time', () => {
    const { host, join, sync, setClock } = wire('fromJoin');
    setClock(1000);
    join('g');
    host.getState().append(seg('a', 1500));
    setClock(8000);
    const again = join('g'); // reconnect on a new connection, fresh store
    sync.resync('g');
    expect(view(again).segments.map((s) => s!.id)).toEqual(['a']);
  });

  test('ops of removed guests are no longer sent; dispose stops everything', () => {
    const { host, join, sync, log } = wire('whole');
    join('g');
    sync.removeGuest('g');
    const n = log.length;
    host.getState().append(seg('z', 1));
    expect(log.length).toBe(n);
    join('h');
    sync.dispose();
    const m = log.length;
    host.getState().append(seg('y', 2));
    expect(log.length).toBe(m);
  });

  test('ops that did not change host state are not forwarded (unknown ids)', () => {
    const { host, join, log } = wire('whole');
    join('g');
    const n = log.length;
    host.getState().update('missing', { text: 'x' });
    expect(log.length).toBe(n);
    const op: TranscriptOp = { op: 'clear' };
    host.getState().apply(op);
    expect(log.at(-1)).toEqual({ t: 'ops', ops: [op] });
  });
});

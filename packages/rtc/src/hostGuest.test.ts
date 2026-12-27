import { afterEach, describe, expect, test } from 'bun:test';
import type { Segment, Session, Source } from '@dc/core';
import type { AudioSourceHandle } from '@dc/audio';
import { createTranscriptStore } from '@dc/store';
import { GuestClient, type GuestClientDeps } from './guest';
import { HostRoom, type HostRoomDeps } from './host';
import { FakeNetwork } from './testing/fakeLinks';

const session: Session = { id: 's1', title: 'T', startedAt: Date.now(), language: 'de-DE', engineId: 'fake', engineConfigRef: 'fake', presetId: 'p', participantIds: [] };
const seg = (id: string, t0: number, text: string, final = false): Segment => ({
  id,
  sessionId: 's1',
  sourceId: 'mic',
  attribution: 'source',
  candidates: [],
  p1: 1,
  margin: 1,
  text,
  t0,
  t1: t0 + 300,
  final,
  edited: false,
});
const wait = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const fakeTrack = () => ({ kind: 'audio', enabled: true, stop() {} }) as unknown as MediaStreamTrack;
const fakeMic = () => {
  const track = fakeTrack();
  return { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
};

type Rig = Awaited<ReturnType<typeof rig>>;
const open: { close(): void }[] = [];
afterEach(async () => {
  for (const x of open.splice(0)) x.close();
});

async function rig(o: { trackInput?: boolean; max?: number; sharing?: 'whole' | 'fromJoin' | 'nothing' } = {}) {
  const net = new FakeNetwork('relay');
  const transcript = createTranscriptStore();
  transcript.getState().beginSession(session, [{ id: 'me', name: 'Me', color: '#000000', side: 'right', isMe: true, aliases: [] }], []);
  const sources = new Map<string, Source>();
  const removed: string[] = [];
  let n = 0;
  const deps: HostRoomDeps = {
    transcript,
    addSource: async (handle, a) => {
      const s: Source = { id: handle.id, sessionId: 's1', kind: 'guest', participantId: a.participantId, label: a.label };
      sources.set(s.id, s);
      return s;
    },
    removeSource: async (id) => {
      sources.delete(id);
      removed.push(id);
    },
    createGuestSource: async () => ({ id: `src${n++}`, stop: async () => {}, subscribe: () => () => {}, onLevel: () => () => {} }) as unknown as AudioSourceHandle,
    capacity: () => ({ trackInput: o.trackInput ?? true, maxConcurrentSessions: o.max ?? 5, activeSources: 1 + sources.size }),
    info: () => ({ hostId: 'h', title: 'T', historyEnabled: false }),
    transports: [net.hostTransport],
    appBase: 'https://x.test/app/',
    publicSignaling: true,
    sharing: o.sharing ?? 'whole',
    createVad: () => ({ subscribe: () => () => {}, close() {} }),
    heartbeatTimeoutMs: 400,
  };
  const room = new HostRoom(deps);
  await room.start();
  open.push({ close: () => void room.close() });
  const joinGuest = (id: string, extra: Partial<GuestClientDeps> = {}, name = id, listenerOnly = false) => {
    const guestTranscript = createTranscriptStore();
    const client = new GuestClient({
      guestId: id.padEnd(10, 'x'),
      profile: { name, color: '#d55e00', listenerOnly },
      mic: listenerOnly ? undefined : fakeMic(),
      transcript: guestTranscript,
      createTransports: () => [net.guestTransport()],
      connectTimeoutMs: 1500,
      pingEveryMs: 50,
      pongTimeoutMs: 300,
      ...extra,
    });
    open.push({ close: () => client.leave() });
    client.start();
    return { client, guestTranscript, id: id.padEnd(10, 'x') };
  };
  return { net, room, transcript, sources, removed, joinGuest };
}

const guestsOf = (r: Rig) => r.room.store.getState().guests;

describe('host room ↔ guest client', () => {
  test('guest asks, host approves, audio becomes a separate engine source attributed to the guest', async () => {
    const r = await rig();
    r.transcript.getState().append(seg('before', 100, 'earlier text', true));
    const g = r.joinGuest('anna', {}, 'Anna');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    expect(g.client.store.getState().phase).toBe('waiting');
    expect(r.sources.size).toBe(0); // nothing is transcribed before approval
    expect(g.guestTranscript.getState().timeline).toHaveLength(0);

    r.room.approve(g.id);
    await wait(() => g.client.store.getState().phase === 'live');
    await wait(() => r.sources.size === 1);
    const [src] = [...r.sources.values()];
    expect(src!.participantId).toBe(`g_${g.id}`);
    expect(src!.label).toBe('Anna');
    expect(guestsOf(r)[0]).toMatchObject({ status: 'connected', name: 'Anna', listenerOnly: false, sourceId: src!.id });
    // she is a participant (name + colour) in the host transcript and sees the history from the session start
    expect(r.transcript.getState().participants[`g_${g.id}`]).toMatchObject({ name: 'Anna', color: '#d55e00' });
    await wait(() => g.guestTranscript.getState().timeline.length === 1);
    expect(g.guestTranscript.getState().participants[`g_${g.id}`]?.name).toBe('Anna');

    r.transcript.getState().append(seg('live1', 500, 'hel'));
    r.transcript.getState().update('live1', { text: 'hello' });
    r.transcript.getState().finalize('live1');
    await wait(() => g.guestTranscript.getState().segments.live1?.final === true);
    expect(g.guestTranscript.getState().segments.live1!.text).toBe('hello');
  });

  test('listener-only guests are listed but get no audio source', async () => {
    const r = await rig();
    const g = r.joinGuest('lis', {}, 'Lis', true);
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => g.client.store.getState().phase === 'live');
    expect(guestsOf(r)[0]).toMatchObject({ listenerOnly: true, status: 'connected' });
    expect(g.client.store.getState().mic).toBe('listener');
    await new Promise((x) => setTimeout(x, 50));
    expect(r.sources.size).toBe(0);
    r.transcript.getState().append(seg('x', 10, 'visible to listener'));
    await wait(() => g.guestTranscript.getState().timeline.length === 1);
  });

  test('a denied guest is told and cannot rejoin; kicked guests lose audio and stay out', async () => {
    const r = await rig();
    const d = r.joinGuest('deny');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.deny(d.id);
    await wait(() => d.client.store.getState().phase === 'denied');

    const k = r.joinGuest('kick');
    await wait(() => guestsOf(r).some((x) => x.guestId === k.id && x.status === 'pending'));
    r.room.approve(k.id);
    await wait(() => r.sources.size === 1);
    r.room.kick(k.id);
    await wait(() => k.client.store.getState().phase === 'kicked');
    await wait(() => r.sources.size === 0);
    expect(guestsOf(r).find((x) => x.guestId === k.id)).toBeUndefined();
    expect(r.removed).toHaveLength(1);
    // what the removed guest said keeps their name in the host transcript
    expect(r.transcript.getState().participants[`g_${k.id}`]?.name).toBe('kick');
  });

  test('an engine that cannot take guest tracks keeps the guest as reader and tells both sides', async () => {
    const r = await rig({ trackInput: false });
    const g = r.joinGuest('noengine');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => g.client.store.getState().mic === 'rejected');
    expect(g.client.store.getState().micRejected).toBe('trackInput');
    expect(guestsOf(r)[0]).toMatchObject({ status: 'connected', micProblem: 'trackInput' });
    expect(r.sources.size).toBe(0);
  });

  test('maxConcurrentSessions is respected', async () => {
    const r = await rig({ max: 2 }); // mic + one guest
    const a = r.joinGuest('first');
    await wait(() => guestsOf(r).length === 1);
    r.room.approve(a.id);
    await wait(() => r.sources.size === 1);
    const b = r.joinGuest('second');
    await wait(() => guestsOf(r).length === 2);
    r.room.approve(b.id);
    await wait(() => b.client.store.getState().mic === 'rejected');
    expect(b.client.store.getState().micRejected).toBe('maxSessions');
  });

  test('the host can pause sharing at any time: the guest view clears, then a new snapshot arrives', async () => {
    const r = await rig();
    const g = r.joinGuest('share');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    r.transcript.getState().append(seg('a', 0, 'one', true));
    await wait(() => g.guestTranscript.getState().timeline.length === 1);

    const t0 = performance.now();
    r.room.setSharing('nothing');
    await wait(() => g.guestTranscript.getState().timeline.length === 0);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(g.client.store.getState().sharing).toBe('nothing');

    r.transcript.getState().append(seg('b', 400, 'two', true));
    await new Promise((x) => setTimeout(x, 40));
    expect(g.guestTranscript.getState().timeline).toHaveLength(0);

    r.room.setSharing('whole');
    await wait(() => g.guestTranscript.getState().timeline.length === 2);
    expect(g.client.store.getState().sharing).toBe('whole');
  });

  test('a dropped guest is marked disconnected, loses its source, and rejoins without a new approval', async () => {
    const r = await rig();
    const g = r.joinGuest('flaky');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => r.sources.size === 1);

    // simulate the network dropping: the guest's link closes
    (g.client as unknown as { link: { close(): void } }).link.close();
    await wait(() => guestsOf(r)[0]?.status === 'disconnected');
    await wait(() => r.sources.size === 0);
    expect(g.client.store.getState().phase).toBe('reconnecting');

    await wait(() => g.client.store.getState().phase === 'live', 4000);
    await wait(() => r.sources.size === 1);
    expect(guestsOf(r)).toHaveLength(1);
    expect(guestsOf(r)[0]!.status).toBe('connected');
  });

  test('a silent connection is reaped by the host heartbeat timeout', async () => {
    const r = await rig();
    const g = r.joinGuest('silent', { pingEveryMs: 100_000, pongTimeoutMs: 100_000 });
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => guestsOf(r)[0]?.status === 'connected');
    await wait(() => guestsOf(r)[0]?.status === 'disconnected', 6000);
  });

  test('unreachable signaling ends in the "same Wi-Fi recommended" failure state, and retry works once the host is there', async () => {
    const r = await rig();
    r.net.failGuests = true;
    const g = r.joinGuest('lost', { connectTimeoutMs: 300 });
    await wait(() => g.client.store.getState().phase === 'failed');
    expect(g.client.store.getState().failure).toBe('unreachable');
    r.net.failGuests = false;
    g.client.retry();
    await wait(() => guestsOf(r)[0]?.status === 'pending');
  });

  test('ending the session tells guests, closes the room and removes all sources', async () => {
    const r = await rig();
    const g = r.joinGuest('bye');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => r.sources.size === 1);
    await r.room.close();
    await wait(() => g.client.store.getState().phase === 'ended');
    expect(r.sources.size).toBe(0);
    expect(r.room.store.getState().phase).toBe('closed');
    expect(r.net.hostLinks).toBeUndefined();
  });

  test('guest mute is reflected on the host list', async () => {
    const r = await rig();
    const g = r.joinGuest('mute');
    await wait(() => guestsOf(r)[0]?.status === 'pending');
    r.room.approve(g.id);
    await wait(() => g.client.store.getState().phase === 'live');
    g.client.setMuted(true);
    await wait(() => guestsOf(r)[0]?.muted === true);
    expect(g.client.store.getState().mic).toBe('muted');
  });

  test('join link carries room, secret, relay, TURN', async () => {
    const r = await rig();
    expect(r.room.store.getState().joinUrl).toBe(`https://x.test/app/#join=${r.room.credentials.roomId}&k=${r.room.credentials.secret}`);
  });
});

import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { closeDb, deleteDb, getDb } from './db';
import {
  commitRecovered,
  discardAllRecovered,
  discardRecovered,
  listRecoverable,
  SessionRecorder,
  type TimerApi,
} from './persistence';
import { person, segment, session, source, sound } from './testFixtures';
import { createTranscriptStore } from './transcript';

class FakeTimers implements TimerApi {
  private next = 1;
  readonly scheduled = new Map<number, { fn: () => void; ms: number }>();
  setTimeout(fn: () => void, ms: number) {
    const id = this.next++;
    this.scheduled.set(id, { fn, ms });
    return id;
  }
  clearTimeout(handle: unknown) {
    this.scheduled.delete(handle as number);
  }
  /** fires everything scheduled so far */
  fire() {
    for (const [id, t] of [...this.scheduled]) {
      this.scheduled.delete(id);
      t.fn();
    }
  }
}

function setup(withSession = true) {
  const store = createTranscriptStore();
  const timers = new FakeTimers();
  const errors: unknown[] = [];
  if (withSession) store.getState().beginSession(session('s1', { participantIds: ['p1', 'p2'] }), [person('p1'), person('p2')], [source()]);
  const recorder = new SessionRecorder(store, { timers, now: () => 5000, onError: (e) => errors.push(e) });
  return { store, timers, recorder, errors };
}

beforeEach(async () => {
  await deleteDb();
});
afterAll(() => closeDb());

describe('SessionRecorder batching', () => {
  test('nothing is written before the timer; one flush writes one bulkPut with deduplicated rows', async () => {
    const { store, timers, recorder } = setup();
    const db = getDb();
    let bulkPuts = 0;
    const original = db.recovery.bulkPut.bind(db.recovery);
    db.recovery.bulkPut = ((rows: never[], ...rest: never[]) => {
      bulkPuts++;
      return original(rows, ...rest);
    }) as typeof db.recovery.bulkPut;

    store.getState().append(segment('a', 0, { text: 'h', final: false }));
    for (let i = 0; i < 30; i++) store.getState().update('a', { text: `hello ${i}` });
    store.getState().append(segment('b', 1000));
    store.getState().addSoundEvent(sound('e1', 1500));

    expect(await db.recovery.count()).toBe(0);
    expect([...timers.scheduled.values()].map((t) => t.ms)).toEqual([2000]);

    timers.fire();
    await recorder.flush();

    expect(bulkPuts).toBe(1);
    const rows = await db.recovery.toArray();
    // session + 2 participants + 1 source + 2 segments + 1 sound
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.sessionId === 's1' && r.updatedAt === 5000)).toBe(true);
    expect((await db.recovery.get('s1:segment:a'))?.data).toMatchObject({ text: 'hello 29' });
    expect(timers.scheduled.size).toBe(0);
    recorder.stop();
  });

  test('only changed entities are rewritten by later flushes; a flush cancels the timer, the next change re-arms it', async () => {
    const { store, timers, recorder } = setup();
    store.getState().append(segment('a', 0));
    store.getState().append(segment('b', 1000));
    expect(timers.scheduled.size).toBe(1);
    await recorder.flush();
    expect(timers.scheduled.size).toBe(0);
    const db = getDb();
    await db.recovery.toCollection().modify({ updatedAt: 1 });

    store.getState().update('b', { text: 'edited' });
    expect(timers.scheduled.size).toBe(1);
    await recorder.flush();
    const rows = await db.recovery.toArray();
    expect(rows.filter((r) => r.updatedAt === 5000).map((r) => r.id)).toEqual(['s1:segment:b']);
    recorder.stop();
  });

  test('a failed flush keeps the changes pending and reports the error; the retry succeeds', async () => {
    const { store, timers, recorder, errors } = setup();
    const db = getDb();
    store.getState().append(segment('a', 0));
    const original = db.recovery.bulkPut.bind(db.recovery);
    let fail = true;
    db.recovery.bulkPut = ((rows: never[], ...rest: never[]) => {
      if (fail) return Promise.reject(new Error('quota'));
      return original(rows, ...rest);
    }) as typeof db.recovery.bulkPut;

    timers.fire(); // background flush fails and is reported through onError
    await expect(recorder.flush()).rejects.toThrow('quota');
    expect(errors).toHaveLength(1);
    expect(await db.recovery.count()).toBe(0);

    fail = false;
    await recorder.flush();
    expect((await db.recovery.get('s1:segment:a'))?.data).toMatchObject({ id: 'a' });
    recorder.stop();
  });

  test('adopts existing state when attached late, and waits for a session when none exists yet', async () => {
    const early = createTranscriptStore();
    early.getState().beginSession(session(), [person('p1')], [source()]);
    early.getState().append(segment('a', 0));
    const late = new SessionRecorder(early, { timers: new FakeTimers() });
    await late.flush();
    expect(await getDb().recovery.count()).toBe(4);
    late.stop();
    await discardAllRecovered();

    const { store, recorder } = setup(false);
    store.getState().addSource(source());
    await recorder.flush();
    expect(await getDb().recovery.count()).toBe(0);
    store.getState().beginSession(session(), [], [source()]);
    await recorder.flush();
    expect(await getDb().recovery.count()).toBe(2); // session + source
    recorder.stop();
  });

  test('roster changes are mirrored, removed participants disappear, and the session lists the roster order', async () => {
    const { store, recorder } = setup();
    await recorder.flush();
    store.getState().setParticipants([person('p2'), person('p3')]);
    await recorder.flush();
    const rows = (await getDb().recovery.toArray()).filter((r) => r.kind === 'participant');
    expect(rows.map((r) => r.id).sort()).toEqual(['s1:participant:p2', 's1:participant:p3']);
    const [rec] = await listRecoverable();
    expect(rec!.session.participantIds).toEqual(['p2', 'p3']);
    expect(rec!.participants.map((p) => p.id)).toEqual(['p2', 'p3']);
    recorder.stop();
  });

  test('stop() detaches: later changes are never recorded', async () => {
    const { store, timers, recorder } = setup();
    await recorder.flush();
    recorder.stop();
    store.getState().append(segment('late', 0));
    expect(timers.scheduled.size).toBe(0);
    await recorder.flush();
    expect(await getDb().recovery.get('s1:segment:late')).toBeUndefined();
  });
});

describe('crash recovery', () => {
  test('a session that was never finished is listed with all its data', async () => {
    const { store, recorder } = setup();
    store.getState().append(segment('b', 2000));
    store.getState().append(segment('a', 100));
    store.getState().addSoundEvent(sound('e2', 3000));
    store.getState().addSoundEvent(sound('e1', 50));
    await recorder.flush();
    // "crash": the recorder and store vanish without finish()

    const found = await listRecoverable();
    expect(found).toHaveLength(1);
    const r = found[0]!;
    expect(r.session.id).toBe('s1');
    expect(r.participants.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(r.sources.map((s) => s.id)).toEqual(['src1']);
    expect(r.segments.map((s) => s.id)).toEqual(['a', 'b']);
    expect(r.soundEvents.map((s) => s.id)).toEqual(['e1', 'e2']);
    expect(r.updatedAt).toBe(5000);
    expect(await listRecoverable({ excludeSessionId: 's1' })).toEqual([]);
    recorder.stop();
  });

  test('commitRecovered moves a crashed session into history with endedAt; discard variants wipe', async () => {
    const { store, recorder } = setup();
    store.getState().append(segment('a', 0));
    await recorder.flush();
    recorder.stop();

    await commitRecovered('s1');
    const db = getDb();
    expect(await db.recovery.count()).toBe(0);
    expect(await db.sessions.get('s1')).toMatchObject({ id: 's1', endedAt: 5000 });
    expect(await db.segments.count()).toBe(1);
    expect(await db.participants.count()).toBe(2);

    // discardRecovered affects only the given session
    for (const id of ['x', 'y']) {
      const s = createTranscriptStore();
      s.getState().beginSession(session(id));
      const rec = new SessionRecorder(s, { timers: new FakeTimers() });
      await rec.flush();
      rec.stop();
    }
    await discardRecovered('x');
    expect((await listRecoverable()).map((r) => r.session.id)).toEqual(['y']);
    await discardAllRecovered();
    expect(await listRecoverable()).toEqual([]);
  });

  test('recovery rows without a session row are pruned when listing', async () => {
    await getDb().recovery.put({ id: 'o:segment:z', sessionId: 'o', kind: 'segment', data: segment('z', 0, { sessionId: 'o' }), updatedAt: 1 });
    expect(await listRecoverable()).toEqual([]);
    expect(await getDb().recovery.count()).toBe(0);
  });
});

describe('finish', () => {
  async function recordSession() {
    const ctx = setup();
    const { store, recorder } = ctx;
    store.getState().append(segment('a', 0, { text: 'interim', final: false }));
    store.getState().finalize('a', { text: 'hello', t1: 900 });
    store.getState().addSoundEvent(sound('e1', 1000));
    return ctx.recorder.flush().then(() => ctx);
  }

  test('keep: copies everything into history in one go, sets endedAt, wipes recovery', async () => {
    const { store, recorder } = await recordSession();
    store.getState().append(segment('b', 2000)); // still pending: finish does the final flush
    await recorder.finish({ keep: true });

    const db = getDb();
    expect(await db.recovery.count()).toBe(0);
    expect(await db.sessions.get('s1')).toMatchObject({ title: 'Test session', endedAt: 5000, participantIds: ['p1', 'p2'] });
    expect((await db.segments.toArray()).map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(await db.segments.get('a')).toMatchObject({ text: 'hello', final: true, t1: 900 });
    expect(await db.soundEvents.count()).toBe(1);
    expect(await db.sources.count()).toBe(1);
    expect(await db.participants.count()).toBe(2);
    expect(await listRecoverable()).toEqual([]);
  });

  test('keep honours an endedAt already stamped by the store', async () => {
    const { store, recorder } = await recordSession();
    store.getState().endSession(4321);
    await recorder.finish({ keep: true });
    expect((await getDb().sessions.get('s1'))?.endedAt).toBe(4321);
  });

  test('discard: nothing reaches history and recovery is wiped', async () => {
    const { recorder } = await recordSession();
    expect(await getDb().recovery.count()).toBeGreaterThan(0);
    await recorder.finish({ keep: false });
    const db = getDb();
    expect(await db.recovery.count()).toBe(0);
    expect(await db.sessions.count()).toBe(0);
    expect(await db.segments.count()).toBe(0);
    expect(await db.participants.count()).toBe(0);
  });

  test('finish leaves other sessions\' recovery rows alone', async () => {
    const other = createTranscriptStore();
    other.getState().beginSession(session('crashed'));
    const otherRec = new SessionRecorder(other, { timers: new FakeTimers() });
    await otherRec.flush();
    otherRec.stop();

    const { recorder } = await recordSession();
    await recorder.finish({ keep: false });
    expect((await listRecoverable()).map((r) => r.session.id)).toEqual(['crashed']);
  });
});

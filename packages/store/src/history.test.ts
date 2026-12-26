import 'fake-indexeddb/auto';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { defaultAppearance } from './appearance';
import { closeDb, deleteDb, getDb } from './db';
import {
  deleteAllHistory,
  deleteSession,
  getSessionBundle,
  listSessions,
  renameSession,
} from './history';
import { deleteParticipant, listParticipants, upsertParticipant } from './participants';
import { deletePreset, listPresets, savePreset } from './presets';
import { person, segment, session, source, sound } from './testFixtures';
import { deleteAsset, getAsset, listAssets, putAsset } from './assets';

async function seed(id: string, startedAt: number, title: string, texts: string[], participantIds: string[] = []) {
  const db = getDb();
  await db.sessions.put(session(id, { title, startedAt, participantIds }));
  await db.sources.put(source(`src-${id}`, id));
  await db.segments.bulkPut(
    texts.map((text, i) => segment(`${id}-seg${i}`, (texts.length - i) * 1000, { sessionId: id, sourceId: `src-${id}`, text })),
  );
  await db.soundEvents.put(sound(`${id}-snd`, 500, { sessionId: id, sourceId: `src-${id}` }));
  await db.retrainEvents.put({
    id: `${id}-rt`,
    sessionId: id,
    at: 1,
    trigger: 'lowRate',
    speakerIds: [],
    action: 'later',
    lowRateBefore: 0.3,
  });
}

beforeEach(async () => {
  await deleteDb();
});
afterAll(() => closeDb());

describe('listSessions', () => {
  test('newest first, with limit', async () => {
    await seed('old', 1000, 'Old', ['x']);
    await seed('new', 3000, 'New', ['x']);
    await seed('mid', 2000, 'Mid', ['x']);
    expect((await listSessions()).map((r) => r.session.id)).toEqual(['new', 'mid', 'old']);
    expect((await listSessions({ limit: 2 })).map((r) => r.session.id)).toEqual(['new', 'mid']);
    expect((await listSessions())[0]!.matchCount).toBeUndefined();
  });

  test('query matches titles and segment text, case- and diacritic-insensitive, with match counts', async () => {
    await seed('a', 1000, 'Arzttermin', ['Guten Morgen', 'Haben Sie Schmerzen?', 'Nein, keine Schmerzen']);
    await seed('b', 2000, 'Übung Schmerzmanagement', ['hallo']);
    await seed('c', 3000, 'Einkauf', ['Käse und Brot']);
    const hits = await listSessions({ query: 'schmerz' });
    expect(hits.map((h) => [h.session.id, h.matchCount])).toEqual([
      ['b', 0],
      ['a', 2],
    ]);
    expect((await listSessions({ query: 'KASE' })).map((h) => h.session.id)).toEqual(['c']);
    expect((await listSessions({ query: 'uebung' })).length).toBe(0); // no transliteration, only mark stripping
    expect((await listSessions({ query: 'ubung' })).map((h) => h.session.id)).toEqual(['b']);
    expect(await listSessions({ query: 'schmerz', limit: 1 })).toHaveLength(1);
    expect(await listSessions({ query: 'nothing-like-this' })).toEqual([]);
  });

  test('the segment scan is bounded: older sessions beyond the budget match by title only', async () => {
    await seed('a', 1000, 'A', ['needle one']);
    await seed('b', 2000, 'B', ['needle two']);
    const hits = await listSessions({ query: 'needle', maxScannedSegments: 1 });
    expect(hits.map((h) => h.session.id)).toEqual(['b']);
  });
});

describe('getSessionBundle', () => {
  test('assembles participants by id, sources, sorted segments and sound events', async () => {
    await upsertParticipant(person('p1', 'Anna'));
    await upsertParticipant(person('p2', 'Ben'));
    await upsertParticipant(person('p3', 'Not in session'));
    await seed('s', 1000, 'T', ['third', 'second', 'first'], ['p2', 'p1', 'gone']);
    const bundle = await getSessionBundle('s');
    expect(bundle!.session.id).toBe('s');
    expect(bundle!.participants.map((p) => p.name)).toEqual(['Ben', 'Anna']);
    expect(bundle!.segments.map((s) => s.text)).toEqual(['first', 'second', 'third']);
    expect(bundle!.sources.map((s) => s.id)).toEqual(['src-s']);
    expect(bundle!.soundEvents.map((s) => s.id)).toEqual(['s-snd']);
    expect(await getSessionBundle('missing')).toBeUndefined();
  });
});

describe('mutations', () => {
  test('renameSession', async () => {
    await seed('s', 1, 'Before', []);
    await renameSession('s', 'After');
    expect((await getDb().sessions.get('s'))?.title).toBe('After');
  });

  test('deleteSession cascades to every child row and spares other sessions', async () => {
    await seed('a', 1, 'A', ['x', 'y']);
    await seed('b', 2, 'B', ['z']);
    await getDb().recovery.put({ id: 'a:segment:x', sessionId: 'a', kind: 'segment', data: segment('x', 0), updatedAt: 1 });
    await deleteSession('a');
    const db = getDb();
    expect(await db.sessions.toArray().then((r) => r.map((s) => s.id))).toEqual(['b']);
    for (const table of [db.sources, db.segments, db.soundEvents, db.retrainEvents]) {
      expect((await table.toArray()).every((row) => row.sessionId === 'b')).toBe(true);
      expect(await table.count()).toBe(1);
    }
    expect(await db.recovery.count()).toBe(0);
  });

  test('deleteAllHistory clears sessions and children but keeps regulars and presets', async () => {
    await seed('a', 1, 'A', ['x']);
    await seed('b', 2, 'B', ['y']);
    await upsertParticipant(person('p1'));
    await savePreset({ name: 'P', appearance: defaultAppearance });
    await deleteAllHistory();
    const db = getDb();
    for (const table of [db.sessions, db.sources, db.segments, db.soundEvents, db.retrainEvents]) {
      expect(await table.count()).toBe(0);
    }
    expect(await db.participants.count()).toBe(1);
    expect(await db.presets.count()).toBe(1);
  });
});

describe('participants (regulars)', () => {
  test('upsert replaces by id, list is sorted by name, delete removes', async () => {
    await upsertParticipant(person('p1', 'Zoe'));
    await upsertParticipant(person('p2', 'Anna'));
    await upsertParticipant(person('p1', 'Zoë', { color: '#112233' }));
    expect((await listParticipants()).map((p) => [p.id, p.name, p.color])).toEqual([
      ['p2', 'Anna', 'palette:0'],
      ['p1', 'Zoë', '#112233'],
    ]);
    await deleteParticipant('p2');
    expect((await listParticipants()).map((p) => p.id)).toEqual(['p1']);
  });
});

describe('presets', () => {
  test('save assigns an id, sanitises, overwrites by id; list sorted; delete', async () => {
    const a = await savePreset({ name: 'Zeta', appearance: { ...defaultAppearance, fontSize: 9999 } });
    expect(a.id.length).toBeGreaterThan(0);
    expect(a.appearance.fontSize).toBe(120);
    const b = await savePreset({ name: 'Alpha', appearance: defaultAppearance });
    await savePreset({ id: a.id, name: 'Zeta 2', appearance: { ...defaultAppearance, theme: 'dark' } });
    const all = await listPresets();
    expect(all.map((p) => p.name)).toEqual(['Alpha', 'Zeta 2']);
    expect(all[1]!.appearance.theme).toBe('dark');
    await deletePreset(b.id);
    expect((await listPresets()).map((p) => p.id)).toEqual([a.id]);
  });
});

describe('assets', () => {
  test('put/get/list/delete keep blob bytes and metadata', async () => {
    const font = await putAsset({ kind: 'font', name: 'My.woff2', blob: new Blob([new Uint8Array([1, 2, 3])]), mime: 'font/woff2' });
    const image = await putAsset({ kind: 'image', name: 'bg.png', blob: new Blob([new Uint8Array([9])], { type: 'image/png' }) });
    const got = await getAsset(font);
    expect(got).toMatchObject({ kind: 'font', name: 'My.woff2', mime: 'font/woff2' });
    expect([...new Uint8Array(await got!.blob.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await getAsset(image))?.mime).toBe('image/png');
    expect((await listAssets('font')).map((a) => a.id)).toEqual([font]);
    expect(await listAssets()).toHaveLength(2);
    await deleteAsset(font);
    expect(await getAsset(font)).toBeUndefined();
  });
});

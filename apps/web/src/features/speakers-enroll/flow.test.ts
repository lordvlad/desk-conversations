import { describe, expect, test } from 'bun:test';
import {
  addEmbedding,
  applyResult,
  currentId,
  grantConsent,
  initialFlow,
  MAX_TAKE_EMBEDDINGS,
  nextPerson,
  position,
  recordedIds,
  rerecord,
  retake,
  setTakeDone,
  skipCurrent,
  startRound,
  toggleSelected,
  type FlowState,
} from './flow';

const emb = () => new Float32Array([1, 0]);

function started(ids: string[]): FlowState {
  let s = initialFlow({ consent: true, selected: ids });
  s = startRound(s, ids);
  return s;
}

describe('consent and selection', () => {
  test('first visit starts with consent, later visits with the people step', () => {
    expect(initialFlow({ consent: false }).step).toBe('consent');
    expect(initialFlow({ consent: true }).step).toBe('people');
    expect(grantConsent(initialFlow({ consent: false })).step).toBe('people');
    expect(grantConsent(initialFlow({ consent: true })).step).toBe('people');
  });

  test('toggling selects and deselects', () => {
    let s = initialFlow({ consent: true });
    s = toggleSelected(toggleSelected(s, 'a'), 'b');
    expect(s.selected).toEqual(['a', 'b']);
    expect(toggleSelected(s, 'a').selected).toEqual(['b']);
  });

  test('starting a round records the selected people in roster order; nothing selected goes straight to the summary', () => {
    let s = initialFlow({ consent: true, selected: ['c', 'a'] });
    s = startRound(s, ['a', 'b', 'c']);
    expect(s).toMatchObject({ step: 'round', queue: ['a', 'c'], current: 0, sessionIds: ['a', 'c'] });
    expect(startRound(initialFlow({ consent: true }), ['a']).step).toBe('summary');
  });
});

describe('round', () => {
  test('next is only possible once the take is done, and the last person leads to processing', () => {
    let s = started(['a', 'b']);
    expect(currentId(s)).toBe('a');
    expect(nextPerson(s)).toBe(s);
    s = nextPerson(setTakeDone(s, 'a', true));
    expect(currentId(s)).toBe('b');
    expect(position(s)).toEqual({ index: 2, total: 2 });
    s = nextPerson(setTakeDone(s, 'b', true));
    expect(s.step).toBe('processing');
    expect(currentId(s)).toBeUndefined();
  });

  test('embeddings are collected per person and bounded', () => {
    let s = started(['a']);
    for (let i = 0; i < MAX_TAKE_EMBEDDINGS + 5; i++) s = addEmbedding(s, 'a', emb());
    expect(s.takes.a!.embeddings).toHaveLength(MAX_TAKE_EMBEDDINGS);
    expect(addEmbedding(s, 'unknown', emb())).toBe(s);
  });

  test('retake clears the take and picks the next sentence (attempt + 1)', () => {
    let s = started(['a']);
    s = setTakeDone(addEmbedding(s, 'a', emb()), 'a', true);
    s = retake(s);
    expect(s.takes.a).toEqual({ embeddings: [], attempt: 1, done: false });
    expect(retake(s).takes.a!.attempt).toBe(2);
  });

  test('skipping marks the person and advances; skipped people are not recorded', () => {
    let s = started(['a', 'b']);
    s = addEmbedding(s, 'a', emb());
    s = skipCurrent(s);
    expect(s.status.a).toBe('skipped');
    s = addEmbedding(s, 'b', emb());
    s = skipCurrent(s);
    expect(s.step).toBe('processing');
    expect(recordedIds(s)).toEqual([]);
  });
});

describe('result and re-recording', () => {
  test('applyResult sets the statuses and shows the summary; skipped stays skipped', () => {
    let s = started(['a', 'b', 'c']);
    s = skipCurrent(s);
    s = nextPerson(setTakeDone(addEmbedding(s, 'b', emb()), 'b', true));
    s = nextPerson(setTakeDone(addEmbedding(s, 'c', emb()), 'c', true));
    expect(recordedIds(s)).toEqual(['b', 'c']);
    s = applyResult(s, { enrolled: ['b'], tooLittle: ['c'] });
    expect(s.step).toBe('summary');
    expect(s.status).toEqual({ a: 'skipped', b: 'enrolled', c: 'tooLittle' });
  });

  test('re-recording one person keeps the others and uses a new sentence', () => {
    let s = started(['a', 'b']);
    s = nextPerson(setTakeDone(addEmbedding(s, 'a', emb()), 'a', true));
    s = nextPerson(setTakeDone(addEmbedding(s, 'b', emb()), 'b', true));
    s = applyResult(s, { enrolled: ['a', 'b'], tooLittle: [] });
    s = rerecord(s, 'b');
    expect(s).toMatchObject({ step: 'round', queue: ['b'], current: 0, sessionIds: ['a', 'b'] });
    expect(s.takes.b).toEqual({ embeddings: [], attempt: 1, done: false });
    expect(s.status).toEqual({ a: 'enrolled' });
    s = nextPerson(setTakeDone(addEmbedding(s, 'b', emb()), 'b', true));
    s = applyResult(s, { enrolled: ['b'], tooLittle: [] });
    expect(s.status).toEqual({ a: 'enrolled', b: 'enrolled' });
  });

  test('a skipped person can be recorded later from the summary', () => {
    let s = started(['a']);
    s = skipCurrent(s);
    s = applyResult(s, { enrolled: [], tooLittle: [] });
    s = rerecord(s, 'a');
    s = addEmbedding(s, 'a', emb());
    expect(recordedIds(s)).toEqual(['a']);
  });
});

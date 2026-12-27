import { describe, expect, test } from 'bun:test';
import { OpenSegments } from './segments';
import type { SttEvent } from './types';

function setup() {
  const events: SttEvent[] = [];
  return { events, seg: new OpenSegments((e) => events.push(e)) };
}

describe('OpenSegments', () => {
  test('a final closes its interim', () => {
    const { events, seg } = setup();
    seg.interim('a', 'hel');
    expect(seg.has('a')).toBe(true);
    seg.final('a', 'hello');
    expect(seg.has('a')).toBe(false);
    expect(events.map((e) => e.type)).toEqual(['interim', 'final']);
  });
  test('an empty final of a segment that was never shown is dropped', () => {
    const { events, seg } = setup();
    seg.final('x', '  ');
    expect(events).toEqual([]);
  });
  test('an empty final of an open interim is emitted so the bubble disappears', () => {
    const { events, seg } = setup();
    seg.interim('a', 'uh');
    seg.final('a', '');
    expect(events[1]).toMatchObject({ type: 'final', segKey: 'a', text: '' });
  });
  test('retractAll empties every open interim once', () => {
    const { events, seg } = setup();
    seg.interim('a', '1');
    seg.interim('b', '2');
    seg.final('a', 'one');
    seg.retractAll();
    seg.retractAll();
    expect(events.filter((e) => e.type === 'final' && e.text === '').map((e) => (e as { segKey: string }).segKey)).toEqual(['b']);
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import { getEngine, listEngines, registerEngine, subscribeEngines, unregisterEngine } from './registry';
import type { SttEngine } from './types';

const engine = (id: string): SttEngine => ({
  id,
  label: id,
  capabilities: () => {
    throw new Error('unused');
  },
  configSchema: { type: 'object', properties: {} },
  open: async () => {
    throw new Error('unused');
  },
});

const ids: string[] = [];
const reg = (e: SttEngine) => {
  registerEngine(e);
  ids.push(e.id);
};
afterEach(() => {
  for (const id of ids.splice(0)) unregisterEngine(id);
});

describe('engine registry', () => {
  test('keeps registration order and looks up by id', () => {
    const a = engine('a');
    const b = engine('b');
    reg(a);
    reg(b);
    expect(listEngines()).toEqual([a, b]);
    expect(getEngine('b')).toBe(b);
    unregisterEngine('a');
    expect(listEngines()).toEqual([b]);
    expect(getEngine('a')).toBeUndefined();
  });

  test('duplicate id throws unless it is the same instance', () => {
    const a = engine('a');
    reg(a);
    expect(() => registerEngine(a)).not.toThrow();
    expect(listEngines()).toEqual([a]);
    expect(() => registerEngine(engine('a'))).toThrow(/already registered/);
  });

  test('list snapshot keeps identity until the registry changes', () => {
    reg(engine('a'));
    const s1 = listEngines();
    expect(listEngines()).toBe(s1);
    reg(engine('b'));
    expect(listEngines()).not.toBe(s1);
    expect(s1).toHaveLength(1);
  });

  test('subscribers are notified on change only, and can unsubscribe', () => {
    const seen: string[][] = [];
    const off = subscribeEngines((list) => seen.push(list.map((e) => e.id)));
    reg(engine('a'));
    registerEngine(getEngine('a')!); // no-op
    unregisterEngine('missing'); // no-op
    reg(engine('b'));
    unregisterEngine('a');
    off();
    reg(engine('c'));
    expect(seen).toEqual([['a'], ['a', 'b'], ['b']]);
  });

  test('a throwing subscriber does not block the others', () => {
    const origError = console.error;
    console.error = () => {};
    try {
      let called = 0;
      const off1 = subscribeEngines(() => {
        throw new Error('bad subscriber');
      });
      const off2 = subscribeEngines(() => called++);
      reg(engine('a'));
      off1();
      off2();
      expect(called).toBe(1);
    } finally {
      console.error = origError;
    }
  });
});

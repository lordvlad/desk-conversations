import { afterEach, describe, expect, test } from 'bun:test';
import { createAttributor, listAttributorFactories, registerAttributorFactory, unregisterAttributorFactory } from './registry';
import type { Attributor, AttributorContext } from './types';

const ctx: AttributorContext = { sessionId: 's', participants: [] };
const fake = (id: string): Attributor => ({ id, attribute: () => ({ kind: 'cluster', attribution: { candidates: [], top: 'new', p1: 1, margin: 1 } }) });
const added: string[] = [];
const add = (id: string, priority: number, create: (c: AttributorContext) => Attributor | undefined) => {
  registerAttributorFactory({ id, priority, create });
  added.push(id);
};

afterEach(() => {
  for (const id of added.splice(0)) unregisterAttributorFactory(id);
});

describe('attributor registry', () => {
  test('the default source attributor is pre-registered at priority 0', () => {
    expect(listAttributorFactories().map((f) => [f.id, f.priority])).toEqual([['source', 0]]);
    expect(createAttributor(ctx).id).toBe('source');
  });

  test('highest priority wins', () => {
    add('low', 5, () => fake('low'));
    add('high', 10, () => fake('high'));
    expect(createAttributor(ctx).id).toBe('high');
    expect(listAttributorFactories().map((f) => f.id)).toEqual(['high', 'low', 'source']);
  });

  test('a declining factory falls through to the next one', () => {
    add('picky', 10, () => undefined);
    add('mid', 5, () => fake('mid'));
    expect(createAttributor(ctx).id).toBe('mid');
    unregisterAttributorFactory('mid');
    expect(createAttributor(ctx).id).toBe('source');
  });

  test('the factory receives the session context and re-registering replaces by id', () => {
    let seen: AttributorContext | undefined;
    add('spy', 3, (c) => ((seen = c), fake('spy-1')));
    expect(createAttributor({ ...ctx, primaryParticipantId: 'me' }).id).toBe('spy-1');
    expect(seen?.primaryParticipantId).toBe('me');
    add('spy', 3, () => fake('spy-2'));
    expect(createAttributor(ctx).id).toBe('spy-2');
    expect(listAttributorFactories().filter((f) => f.id === 'spy')).toHaveLength(1);
  });
});

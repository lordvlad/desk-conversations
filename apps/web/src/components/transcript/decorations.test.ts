import { describe, expect, test } from 'bun:test';
import type { Segment } from '@dc/core';
import type { BubbleDecorationDef } from '../../ext/live';
import { applyDecorations, dataAttributes } from './decorations';

const segment = { id: 's1', text: 'hi', p1: 0.6, final: true } as Segment;
const ctx = { segment, participant: undefined };
const def = (over: Partial<BubbleDecorationDef> & { id: string }): BubbleDecorationDef => ({
  placement: 'footer',
  component: () => null,
  ...over,
});

describe('applyDecorations', () => {
  test('buckets by placement in registry order', () => {
    const r = applyDecorations(
      [def({ id: 'a', placement: 'header' }), def({ id: 'b', placement: 'footer' }), def({ id: 'c', placement: 'header' })],
      ctx,
    );
    expect(r.header.map((d) => d.id)).toEqual(['a', 'c']);
    expect(r.footer.map((d) => d.id)).toEqual(['b']);
    expect(r['before-text']).toEqual([]);
  });

  test('invisible decorations contribute nothing, not even bubble props', () => {
    const r = applyDecorations(
      [def({ id: 'x', visible: () => false, bubbleProps: () => ({ className: 'hidden-one', data: { a: '1' } }) })],
      ctx,
    );
    expect(r.footer).toEqual([]);
    expect(r.className).toBe('');
    expect(r.data).toEqual({});
  });

  test('merges class names and data attributes, skipping undefined values', () => {
    const r = applyDecorations(
      [
        def({ id: 'a', bubbleProps: ({ segment: s }) => ({ className: 'is-uncertain', data: { certainty: s.p1 < 0.8 ? 'uncertain' : undefined } }) }),
        def({ id: 'b', bubbleProps: () => ({ className: 'second', data: { 'data-flag': 'on', gone: undefined } }) }),
        def({ id: 'c', bubbleProps: () => undefined }),
      ],
      ctx,
    );
    expect(r.className.trim()).toBe('is-uncertain second');
    expect(r.data).toEqual({ certainty: 'uncertain', flag: 'on' });
    expect(dataAttributes(r.data)).toEqual({ 'data-certainty': 'uncertain', 'data-flag': 'on' });
  });

  test('a throwing decoration is dropped without breaking the others', () => {
    const original = console.error;
    console.error = () => {};
    try {
      const r = applyDecorations(
        [
          def({ id: 'bad', visible: () => { throw new Error('boom'); } }),
          def({ id: 'good', placement: 'after-text' }),
        ],
        ctx,
      );
      expect(r['after-text'].map((d) => d.id)).toEqual(['good']);
      expect(r.footer).toEqual([]);
    } finally {
      console.error = original;
    }
  });
});

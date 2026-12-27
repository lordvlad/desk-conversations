import { describe, expect, test } from 'bun:test';
import { confusablePairs, heatColor, similarTo } from './heat';

const lightnessOf = (bg: string): number => Number(/hsl\(\d+ \d+% ([\d.]+)%\)/.exec(bg)?.[1]);

describe('heatColor', () => {
  test('lightness falls monotonically from min to max and clamps outside', () => {
    const l = [0, 0.25, 0.5, 0.75, 1].map((v) => lightnessOf(heatColor(v).background));
    for (let i = 1; i < l.length; i++) expect(l[i]!).toBeLessThan(l[i - 1]!);
    expect(heatColor(-3).background).toBe(heatColor(0).background);
    expect(heatColor(9).background).toBe(heatColor(1).background);
  });

  test('text flips to white on dark cells and black on light cells', () => {
    expect(heatColor(0).color).toBe('#111418');
    expect(heatColor(1).color).toBe('#ffffff');
  });

  test('custom range and no-data cells', () => {
    expect(heatColor(5, 0, 10).background).toBe(heatColor(0.5).background);
    expect(heatColor(Number.NaN).background).toBe('transparent');
    expect(heatColor(1, 2, 2).background).toBe('transparent');
  });
});

describe('confusable pairs', () => {
  const cos = { a: { a: 1, b: 0.7, c: 0.1 }, b: { a: 0.7, b: 1, c: 0.55 }, c: { a: 0.1, b: 0.55, c: 1 } };
  const ids = ['a', 'b', 'c'];

  test('lists unordered pairs at or above the threshold, most similar first', () => {
    expect(confusablePairs(cos, ids, 0.5)).toEqual([
      { a: 'a', b: 'b', cos: 0.7 },
      { a: 'b', b: 'c', cos: 0.55 },
    ]);
    expect(confusablePairs(cos, ids, 0.8)).toEqual([]);
  });

  test('uses the mirrored entry when one direction is missing', () => {
    expect(confusablePairs({ a: { b: 0.9 } }, ['a', 'b'], 0.5)).toEqual([{ a: 'a', b: 'b', cos: 0.9 }]);
    expect(confusablePairs({ b: { a: 0.9 } }, ['a', 'b'], 0.5)).toEqual([{ a: 'a', b: 'b', cos: 0.9 }]);
  });

  test('similarTo returns the partner ids for one speaker', () => {
    expect(similarTo('b', cos, ids, 0.5).map((s) => s.id)).toEqual(['a', 'c']);
    expect(similarTo('a', cos, ids, 0.5).map((s) => s.id)).toEqual(['b']);
  });
});

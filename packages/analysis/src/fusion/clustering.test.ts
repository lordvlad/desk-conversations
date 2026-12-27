import { describe, expect, test } from 'bun:test';
import { agglomerate } from './clustering';
import { Synth } from './testkit';

describe('agglomerate (average linkage)', () => {
  test('separates three voices and keeps indices ascending per group', () => {
    const synth = new Synth(21);
    const protos = [synth.proto(), synth.proto(), synth.proto()];
    const embs = Array.from({ length: 18 }, (_, i) => synth.sample(protos[i % 3]!));
    const groups = agglomerate(embs, 0.45);
    expect(groups).toHaveLength(3);
    for (const g of groups) {
      expect(new Set(g.map((i) => i % 3)).size).toBe(1);
      expect(g).toHaveLength(6);
      expect([...g].sort((a, b) => a - b)).toEqual(g);
    }
  });

  test('windows below the linkage threshold stay singletons; threshold 1 merges nothing', () => {
    const synth = new Synth(22);
    const embs = Array.from({ length: 6 }, () => synth.proto());
    expect(agglomerate(embs, 0.45)).toHaveLength(6);
    const protos = synth.proto();
    const same = Array.from({ length: 4 }, () => synth.sample(protos));
    expect(agglomerate(same, 0.99)).toHaveLength(4);
    expect(agglomerate(same, 0.3)).toHaveLength(1);
  });

  test('average (not single) linkage: a chain of near-neighbours does not collapse into one group', () => {
    const dim = 3;
    const v = (deg: number) => new Float32Array([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0]);
    // 0°, 35°, 70°, 105°: neighbours are 35° apart (cos .82), the ends are 105° apart (cos −.26)
    const groups = agglomerate([v(0), v(35), v(70), v(105)], 0.45);
    expect(dim).toBe(3);
    expect(groups.length).toBeGreaterThan(1);
  });

  test('empty input', () => {
    expect(agglomerate([], 0.5)).toEqual([]);
  });
});

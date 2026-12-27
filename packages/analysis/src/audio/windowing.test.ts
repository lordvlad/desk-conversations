import { describe, expect, test } from 'bun:test';
import { WindowScheduler, type WindowSpec } from './windowing';

/** grows a region from t0 in `step` ms increments up to t1, collecting windows, then closes it */
function simulate(t0: number, t1: number, step = 32, id = 1, sched = new WindowScheduler()): WindowSpec[] {
  const out: WindowSpec[] = [];
  for (let t = t0 + step; t < t1; t += step) out.push(...sched.update({ id, t0, t1: t }));
  out.push(...sched.update({ id, t0, t1 }));
  out.push(...sched.close({ id, t0, t1 }));
  return out;
}

describe('WindowScheduler', () => {
  test('full windows are emitted as soon as a full 1.5 s of region exists, every 0.75 s', () => {
    const s = new WindowScheduler();
    expect(s.update({ id: 1, t0: 1000, t1: 2499 })).toEqual([]);
    expect(s.update({ id: 1, t0: 1000, t1: 2500 })).toEqual([{ regionId: 1, t0: 1000, t1: 2500, short: false }]);
    expect(s.update({ id: 1, t0: 1000, t1: 3249 })).toEqual([]);
    expect(s.update({ id: 1, t0: 1000, t1: 3250 })).toEqual([{ regionId: 1, t0: 1750, t1: 3250, short: false }]);
  });

  test('a jump in region length emits every window that became complete, in order', () => {
    const s = new WindowScheduler();
    const w = s.update({ id: 1, t0: 0, t1: 3100 });
    expect(w.map((x) => [x.t0, x.t1])).toEqual([
      [0, 1500],
      [750, 2250],
      [1500, 3000],
    ]);
  });

  test('region of exactly 3 s: three full windows, no tail (nothing uncovered)', () => {
    const w = simulate(0, 3000);
    expect(w.map((x) => [x.t0, x.t1, x.short])).toEqual([
      [0, 1500, false],
      [750, 2250, false],
      [1500, 3000, false],
    ]);
  });

  test('tail window = last 1.5 s of the region when ≥ 300 ms are uncovered, marked short', () => {
    const w = simulate(0, 2700); // full: [0,1500] [750,2250]; uncovered 450 ms
    expect(w).toEqual([
      { regionId: 1, t0: 0, t1: 1500, short: false },
      { regionId: 1, t0: 750, t1: 2250, short: false },
      { regionId: 1, t0: 1200, t1: 2700, short: true },
    ]);
  });

  test('no tail window when less than 300 ms is uncovered', () => {
    const w = simulate(0, 2540); // uncovered 290 ms
    expect(w.map((x) => x.short)).toEqual([false, false]);
  });

  test('regions shorter than the window give one short window of the whole region', () => {
    expect(simulate(500, 1700)).toEqual([{ regionId: 1, t0: 500, t1: 1700, short: true }]);
    expect(simulate(0, 600)).toEqual([{ regionId: 1, t0: 0, t1: 600, short: true }]);
  });

  test('regions shorter than 300 ms produce nothing, a one-word answer of 0.4 s gets a short window', () => {
    expect(simulate(0, 299)).toEqual([]);
    expect(simulate(0, 256)).toEqual([]);
    expect(simulate(0, 400)).toEqual([{ regionId: 1, t0: 0, t1: 400, short: true }]);
  });

  test('state resets per region (ids), also after a short region', () => {
    const s = new WindowScheduler();
    const a = simulate(0, 2000, 32, 1, s);
    const b = simulate(5000, 6950, 32, 2, s);
    expect(a.every((w) => w.regionId === 1)).toBe(true);
    expect(b[0]).toEqual({ regionId: 2, t0: 5000, t1: 6500, short: false });
    expect(b.at(-1)).toEqual({ regionId: 2, t0: 5450, t1: 6950, short: true });
  });

  test('independent of the update granularity', () => {
    expect(simulate(0, 4321, 32)).toEqual(simulate(0, 4321, 1000));
    expect(simulate(0, 4321, 32)).toEqual(simulate(0, 4321, 7));
  });

  test('custom geometry', () => {
    const s = new WindowScheduler({ windowMs: 1000, hopMs: 500, minTailMs: 200, minWindowMs: 300 });
    expect(simulate(0, 1800, 100, 1, s).map((w) => [w.t0, w.t1, w.short])).toEqual([
      [0, 1000, false],
      [500, 1500, false],
      [800, 1800, true],
    ]);
  });
});

import { describe, expect, test } from 'bun:test';
import { SCENARIOS } from './testing/crosstalkScenarios';
import { simulate, type Score } from './testing/crosstalkSim';

const fmt = (s: Score) => `dup ${s.duplicates} falseDrop ${s.falseDrops} wrongOwner ${s.wrongOwner} retracted ${s.retractions}`;

describe('cross-talk simulation (before = legacy gate, after = dedup filter)', () => {
  const rows: string[] = [];
  const totals = { legacy: { d: 0, f: 0 }, normal: { d: 0, f: 0 }, strict: { d: 0, f: 0 }, off: { d: 0, f: 0 } };
  for (const sc of SCENARIOS) {
    test(sc.name, async () => {
      const off = await simulate(sc, 'off');
      const legacy = await simulate(sc, 'legacy');
      const normal = await simulate(sc, 'normal');
      const strict = await simulate(sc, 'strict');
      const gated = await simulate({ ...sc, preGate: true }, 'normal');
      rows.push(`${sc.name} (${sc.utts.length} utts)\n   off     ${fmt(off)}\n   before  ${fmt(legacy)}\n   normal  ${fmt(normal)}\n   strict  ${fmt(strict)}\n   n+gate  ${fmt(gated)}`);
      for (const [k, v] of [['off', off], ['legacy', legacy], ['normal', normal], ['strict', strict]] as const) {
        totals[k].d += v.duplicates;
        totals[k].f += v.falseDrops;
      }
      const overlap = sc.name.includes('overlapping');
      // an owner's words are (almost) never lost; in the adversarial overlap scenario one casualty is tolerated
      expect(normal.falseDrops).toBeLessThanOrEqual(overlap ? 1 : 0);
      expect(strict.falseDrops).toBeLessThanOrEqual(1);
      expect(gated.falseDrops).toBeLessThanOrEqual(overlap ? 2 : 0);
      // far fewer visible duplicates than the legacy gate, and the unfiltered baseline really is noisy
      expect(off.duplicates).toBeGreaterThan(legacy.duplicates);
      expect(normal.duplicates).toBeLessThanOrEqual(Math.ceil(legacy.duplicates / 3));
      expect(strict.duplicates).toBeLessThanOrEqual(normal.duplicates + 1);
      expect(normal.wrongOwner).toBeLessThanOrEqual(legacy.wrongOwner);
    });
  }
  test('report', () => {
    console.log(`\n${rows.join('\n')}\nTOTAL duplicates/falseDrops: ${JSON.stringify(totals)}`);
  });
});

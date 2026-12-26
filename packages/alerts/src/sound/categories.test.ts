import { describe, expect, test } from 'bun:test';
import {
  CLASS,
  DISTANT_SPEECH_MAX_RMS,
  SOUND_CATEGORIES,
  SOUND_CATEGORY_IDS,
  defaultSoundSettings,
  scoreCategories,
} from './categories';

const scores = (entries: Record<number, number>): Float32Array => {
  const s = new Float32Array(521);
  for (const [i, v] of Object.entries(entries)) s[Number(i)] = v;
  return s;
};

describe('category grouping', () => {
  test('every category id has a definition with valid, unique class indices', () => {
    expect(SOUND_CATEGORIES.map((c) => c.id)).toEqual([...SOUND_CATEGORY_IDS]);
    const seen = new Set<string>();
    for (const c of SOUND_CATEGORIES) {
      expect(c.classes.length).toBeGreaterThan(0);
      for (const i of c.classes) {
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(521);
        // speech classes are the only ones shared (none): a class belongs to one category
        const key = String(i);
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }
  });

  test('the class indices are the AudioSet ones (spot checks against yamnet_class_map.csv)', () => {
    expect(CLASS.doorbell).toBe(349);
    expect(CLASS.knock).toBe(353);
    expect(CLASS.smokeDetector).toBe(393);
    expect(CLASS.fireAlarm).toBe(394);
    expect(CLASS.babyCry).toBe(20);
    expect(CLASS.bark).toBe(70);
    expect(CLASS.applause).toBe(62);
    expect(CLASS.music).toBe(132);
  });

  test('a category scores as the maximum of its classes and reports the winning class', () => {
    const r = scoreCategories(scores({ [CLASS.doorbell]: 0.2, [CLASS.knock]: 0.7, [CLASS.bark]: 0.1 }), 0.05);
    expect(r.doorbell).toEqual({ score: expect.closeTo(0.7, 5), classIndex: CLASS.knock });
    expect(r.dog.score).toBeCloseTo(0.1, 5);
    expect(r.alarm.score).toBe(0);
  });

  test('"speech in another room" needs speech that is faint, not silent and not loud', () => {
    const speech = scores({ [CLASS.speech]: 0.9 });
    expect(scoreCategories(speech, 0.05).distantSpeech.score).toBe(0);
    expect(scoreCategories(speech, DISTANT_SPEECH_MAX_RMS / 2).distantSpeech.score).toBeCloseTo(0.9, 5);
    expect(scoreCategories(speech, 0.00001).distantSpeech.score).toBe(0);
  });

  test('defaults: urgent categories are alarm only; noisy ambient categories start disabled', () => {
    expect(SOUND_CATEGORIES.filter((c) => c.urgent).map((c) => c.id)).toEqual(['alarm']);
    const d = defaultSoundSettings();
    expect(d.alarm.enabled).toBe(true);
    expect(d.doorbell.enabled).toBe(true);
    expect(d.music.enabled).toBe(false);
    expect(d.distantSpeech.enabled).toBe(false);
    for (const id of SOUND_CATEGORY_IDS) {
      expect(d[id].threshold).toBeGreaterThan(0);
      expect(d[id].threshold).toBeLessThan(1);
      expect(d[id].holdMs).toBeGreaterThan(0);
    }
  });
});

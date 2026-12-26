import { describe, expect, test } from 'bun:test';
import {
  APPEARANCE_LIMITS,
  BUILTIN_PRESETS,
  defaultAppearance,
  parsePresetFile,
  PresetFormatError,
  sanitizeAppearance,
  serializePresets,
} from './appearance';

describe('sanitizeAppearance', () => {
  test('non-objects yield the defaults', () => {
    for (const bad of [undefined, null, 5, 'x', [], true]) expect(sanitizeAppearance(bad)).toEqual(defaultAppearance);
  });

  test('clamps numerics into their documented ranges', () => {
    const a = sanitizeAppearance({
      fontSize: 9999,
      lineHeight: 0,
      letterSpacing: -5,
      bubblePadding: 1,
      bubbleMaxWidth: 500,
      bubbleRadius: -3,
      gradientAngle: 720,
      backgroundOpacity: 2,
      bigCaptionSize: 1,
    });
    expect(a.fontSize).toBe(APPEARANCE_LIMITS.fontSize.max);
    expect(a.lineHeight).toBe(APPEARANCE_LIMITS.lineHeight.min);
    expect(a.letterSpacing).toBe(APPEARANCE_LIMITS.letterSpacing.min);
    expect(a.bubblePadding).toBe(APPEARANCE_LIMITS.bubblePadding.min);
    expect(a.bubbleMaxWidth).toBe(100);
    expect(a.bubbleRadius).toBe(0);
    expect(a.gradientAngle).toBe(360);
    expect(a.backgroundOpacity).toBe(1);
    expect(a.bigCaptionSize).toBe(32);
  });

  test('font weight snaps to hundreds and caption lines to integers', () => {
    expect(sanitizeAppearance({ fontWeight: 449 }).fontWeight).toBe(400);
    expect(sanitizeAppearance({ fontWeight: 460 }).fontWeight).toBe(500);
    expect(sanitizeAppearance({ fontWeight: 5000 }).fontWeight).toBe(900);
    expect(sanitizeAppearance({ bigCaptionLines: 2.6 }).bigCaptionLines).toBe(3);
    expect(sanitizeAppearance({ bigCaptionLines: 0 }).bigCaptionLines).toBe(1);
  });

  test('wrongly typed or unknown values fall back to the default; unknown keys are stripped', () => {
    const a = sanitizeAppearance({
      fontSize: '30',
      lineHeight: NaN,
      letterSpacing: Infinity,
      theme: 'neon',
      showNames: 'yes',
      bubbleStyle: 5,
      evil: 1,
      __proto__: { polluted: true },
    });
    expect(a).toEqual(defaultAppearance);
    expect('evil' in a).toBe(false);
  });

  test('validates colours as #rrggbb and keeps empty only for the background colour', () => {
    const a = sanitizeAppearance({
      backgroundColor: '  #AABBCC ',
      gradientFrom: 'hsl(1,2%,3%)',
      gradientTo: '#12345',
    });
    expect(a.backgroundColor).toBe('#aabbcc');
    expect(a.gradientFrom).toBe(defaultAppearance.gradientFrom);
    expect(a.gradientTo).toBe(defaultAppearance.gradientTo);
    expect(sanitizeAppearance({ backgroundColor: '' }).backgroundColor).toBe('');
    expect(sanitizeAppearance({ backgroundColor: 'red' }).backgroundColor).toBe('');
    expect(sanitizeAppearance({ gradientFrom: '' }).gradientFrom).toBe(defaultAppearance.gradientFrom);
  });

  test('is idempotent and accepts valid values unchanged', () => {
    const custom = { ...defaultAppearance, theme: 'hc-dark' as const, fontSize: 40.5, fontWeight: 700, bigCaptionLines: 3 as const };
    expect(sanitizeAppearance(custom)).toEqual(custom);
    const once = sanitizeAppearance({ fontSize: 3, theme: 'dark' });
    expect(sanitizeAppearance(once)).toEqual(once);
  });
});

describe('built-in presets', () => {
  test('are valid, distinct and follow the documented traits', () => {
    expect(BUILTIN_PRESETS.map((p) => p.id)).toEqual(['default', 'high-contrast', 'dyslexia', 'lecture-big']);
    for (const p of BUILTIN_PRESETS) expect(sanitizeAppearance(p.appearance)).toEqual(p.appearance);
    const byId = Object.fromEntries(BUILTIN_PRESETS.map((p) => [p.id, p.appearance]));
    expect(byId['high-contrast']).toMatchObject({ theme: 'hc-dark', speakerColorMode: 'accent-bar', fontWeight: 700 });
    expect(byId['high-contrast']!.fontSize).toBeGreaterThan(defaultAppearance.fontSize);
    expect(byId.dyslexia).toMatchObject({ fontFamily: 'opendyslexic', lineHeight: 1.8, letterSpacing: 0.08 });
    expect(byId['lecture-big']).toMatchObject({ displayMode: 'script', fontSize: 28, timestamps: 'turn' });
    expect(byId.default).toMatchObject({ speakerPalette: 'okabe-ito', bubbleStyle: 'rounded', fontSize: 22, theme: 'system' });
  });
});

describe('preset files', () => {
  const entries = [
    { name: 'Lecture', appearance: { ...defaultAppearance, fontSize: 40 } },
    { name: 'Ünïcode ✓', appearance: { ...defaultAppearance, theme: 'dark' as const } },
  ];

  test('round trip', () => {
    expect(parsePresetFile(serializePresets(entries))).toEqual(entries);
    const file = JSON.parse(serializePresets(entries));
    expect(file.format).toBe('desk-conversations-presets');
    expect(file.version).toBe(1);
  });

  test('sanitises every appearance and trims names', () => {
    const text = JSON.stringify({
      format: 'desk-conversations-presets',
      version: 1,
      presets: [{ name: '  A ', appearance: { fontSize: 1000, theme: 'x', junk: 1 } }],
    });
    expect(parsePresetFile(text)).toEqual([
      { name: 'A', appearance: { ...defaultAppearance, fontSize: APPEARANCE_LIMITS.fontSize.max } },
    ]);
  });

  test('accepts a bare entry and a bare appearance object', () => {
    expect(parsePresetFile(JSON.stringify({ name: 'One', appearance: { fontSize: 50 } }))).toEqual([
      { name: 'One', appearance: { ...defaultAppearance, fontSize: 50 } },
    ]);
    const [bare] = parsePresetFile(JSON.stringify({ fontSize: 50, theme: 'dark' }));
    expect(bare!.appearance).toEqual({ ...defaultAppearance, fontSize: 50, theme: 'dark' });
    expect(bare!.name.length).toBeGreaterThan(0);
  });

  const code = (text: string) => {
    try {
      parsePresetFile(text);
    } catch (e) {
      expect(e).toBeInstanceOf(PresetFormatError);
      return (e as PresetFormatError).code;
    }
    return 'no error';
  };

  test('error codes', () => {
    expect(code('{nope')).toBe('invalid-json');
    expect(code('42')).toBe('wrong-format');
    expect(code('{"hello":1}')).toBe('wrong-format');
    expect(code('{"format":"other","version":1,"presets":[]}')).toBe('wrong-format');
    expect(code('{"format":"desk-conversations-presets","version":2,"presets":[]}')).toBe('unsupported-version');
    expect(code('{"format":"desk-conversations-presets","version":1,"presets":[]}')).toBe('empty');
    expect(code('{"format":"desk-conversations-presets","version":1,"presets":"x"}')).toBe('wrong-format');
    expect(code('{"format":"desk-conversations-presets","version":1,"presets":[{"name":"","appearance":{}}]}')).toBe('wrong-format');
    expect(code('{"format":"desk-conversations-presets","version":1,"presets":[{"name":"x"}]}')).toBe('wrong-format');
  });
});

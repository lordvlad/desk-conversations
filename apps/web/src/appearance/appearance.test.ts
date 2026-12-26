import { describe, expect, test } from 'bun:test';
import { defaultAppearance } from '@dc/store';
import { appearanceToCssVars, fontStack, resolveTheme } from './cssVars';
import { PALETTES, contrastRatio, paletteIndex, readableTextColor } from './palettes';

describe('resolveTheme', () => {
  test('system follows OS dark mode and upgrades to high contrast with prefers-contrast: more', () => {
    expect(resolveTheme('system', { prefersDark: false, prefersMoreContrast: false })).toBe('light');
    expect(resolveTheme('system', { prefersDark: true, prefersMoreContrast: false })).toBe('dark');
    expect(resolveTheme('system', { prefersDark: true, prefersMoreContrast: true })).toBe('hc-dark');
    expect(resolveTheme('system', { prefersDark: false, prefersMoreContrast: true })).toBe('hc-light');
  });
  test('explicit themes ignore the OS', () => {
    expect(resolveTheme('light', { prefersDark: true, prefersMoreContrast: true })).toBe('light');
    expect(resolveTheme('hc-dark', { prefersDark: false, prefersMoreContrast: false })).toBe('hc-dark');
  });
});

describe('colour helpers', () => {
  test('contrast ratio of black on white is 21', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });
  test('readable text colour achieves ≥ 4.5:1 on every palette colour (WCAG AA)', () => {
    for (const palette of Object.values(PALETTES)) {
      for (const bg of palette) expect(contrastRatio(bg, readableTextColor(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });
  test('palette tokens', () => {
    expect(paletteIndex('palette:3')).toBe(3);
    expect(paletteIndex('palette:11')).toBe(3);
    expect(paletteIndex('#ff0000')).toBeUndefined();
  });
});

describe('appearanceToCssVars', () => {
  test('maps numeric settings with units and derives bubble geometry from the style', () => {
    const v = appearanceToCssVars({ ...defaultAppearance, fontSize: 40, letterSpacing: 0.1, bubbleStyle: 'square', bubbleRadius: 30 });
    expect(v['--dc-font-size']).toBe('40px');
    expect(v['--dc-letter-spacing']).toBe('0.1em');
    expect(v['--dc-bubble-radius']).toBe('0px');
    expect(appearanceToCssVars({ ...defaultAppearance, bubbleStyle: 'outline' })['--dc-bubble-border-width']).toBe('3px');
  });
  test('gradient and image backgrounds become a layer; a solid colour only sets --dc-bg', () => {
    const g = appearanceToCssVars({ ...defaultAppearance, backgroundType: 'gradient', gradientFrom: '#000000', gradientTo: '#ffffff', gradientAngle: 90 });
    expect(g['--dc-bg-layer']).toBe('linear-gradient(90deg, #000000, #ffffff)');
    const i = appearanceToCssVars({ ...defaultAppearance, backgroundType: 'image' }, 'blob:x');
    expect(i['--dc-bg-layer']).toBe('url("blob:x")');
    expect(appearanceToCssVars({ ...defaultAppearance, backgroundType: 'image' })['--dc-bg-layer']).toBe('none');
    expect(appearanceToCssVars({ ...defaultAppearance, backgroundColor: '#112233' })['--dc-bg']).toBe('#112233');
  });
  test('emits 8 speaker colour pairs from the chosen palette', () => {
    const v = appearanceToCssVars({ ...defaultAppearance, speakerPalette: 'okabe-ito' });
    expect(v['--dc-speaker-0-bg']).toBe('#E69F00');
    expect(Object.keys(v).filter((k) => /^--dc-speaker-\d-bg$/.test(k))).toHaveLength(8);
  });
  test('custom Google font names are sanitised against CSS injection', () => {
    expect(fontStack({ fontFamily: 'custom-google', customGoogleFont: "Foo'; } body { x: y" })).not.toContain(';');
  });
});

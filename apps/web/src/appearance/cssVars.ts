import type { AppearanceSettings, FontFamilySetting, ThemeSetting } from '@dc/core';
import { PALETTES, readableTextColor } from './palettes';

export type ResolvedTheme = 'light' | 'dark' | 'hc-light' | 'hc-dark';

export function resolveTheme(setting: ThemeSetting, env: { prefersDark: boolean; prefersMoreContrast: boolean }): ResolvedTheme {
  if (setting === 'system') {
    const base = env.prefersDark ? 'dark' : 'light';
    return env.prefersMoreContrast ? (`hc-${base}` as ResolvedTheme) : base;
  }
  return setting;
}

/** Mantine only knows light/dark; HC variants are Mantine light/dark plus our own `data-dc-theme` overrides. */
export const mantineSchemeFor = (t: ResolvedTheme): 'light' | 'dark' => (t.endsWith('dark') ? 'dark' : 'light');

const SYSTEM_STACK = `system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif`;
const FAMILY: Record<Exclude<FontFamilySetting, 'custom-google' | 'custom-local'>, string> = {
  system: SYSTEM_STACK,
  atkinson: `'Atkinson Hyperlegible', ${SYSTEM_STACK}`,
  inter: `'Inter Variable', ${SYSTEM_STACK}`,
  lexend: `'Lexend Variable', ${SYSTEM_STACK}`,
  opendyslexic: `'OpenDyslexic', ${SYSTEM_STACK}`,
  mono: `ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace`,
};

export const CUSTOM_LOCAL_FAMILY = 'DC Custom Font';

export function fontStack(a: Pick<AppearanceSettings, 'fontFamily' | 'customGoogleFont'>): string {
  if (a.fontFamily === 'custom-google') {
    const name = a.customGoogleFont.replace(/["'\\;{}]/g, '').trim();
    return name ? `'${name}', ${SYSTEM_STACK}` : SYSTEM_STACK;
  }
  if (a.fontFamily === 'custom-local') return `'${CUSTOM_LOCAL_FAMILY}', ${SYSTEM_STACK}`;
  return FAMILY[a.fontFamily];
}

/**
 * Appearance → CSS custom properties on `<html>`. All visual parameters of the transcript are driven from
 * these variables so live changes never re-render the transcript tree. `bgImageUrl` is the resolved object URL
 * of the background image asset (async, so passed in).
 */
export function appearanceToCssVars(a: AppearanceSettings, bgImageUrl?: string): Record<string, string> {
  const vars: Record<string, string> = {
    '--dc-font-family': fontStack(a),
    '--dc-font-size': `${a.fontSize}px`,
    '--dc-line-height': String(a.lineHeight),
    '--dc-letter-spacing': `${a.letterSpacing}em`,
    '--dc-font-weight': String(a.fontWeight),
    '--dc-bubble-padding': `${a.bubblePadding}px`,
    '--dc-bubble-max-width': `${a.bubbleMaxWidth}%`,
    '--dc-bubble-radius': a.bubbleStyle === 'square' ? '0px' : `${a.bubbleRadius}px`,
    '--dc-bubble-border-width': a.bubbleStyle === 'outline' ? '3px' : '0px',
    '--dc-big-size': `${a.bigCaptionSize}px`,
    '--dc-big-lines': String(a.bigCaptionLines),
    '--dc-bg-opacity': String(a.backgroundOpacity),
    '--dc-bg-layer': 'none',
  };
  if (a.backgroundColor) vars['--dc-bg'] = a.backgroundColor;
  if (a.backgroundType === 'gradient') {
    vars['--dc-bg-layer'] = `linear-gradient(${a.gradientAngle}deg, ${a.gradientFrom}, ${a.gradientTo})`;
  } else if (a.backgroundType === 'image' && bgImageUrl) {
    vars['--dc-bg-layer'] = `url("${bgImageUrl}")`;
  }
  const colors = PALETTES[a.speakerPalette];
  colors.forEach((c, i) => {
    vars[`--dc-speaker-${i}-bg`] = c;
    vars[`--dc-speaker-${i}-fg`] = readableTextColor(c);
  });
  return vars;
}

/** `data-*` attributes on `<html>` that CSS selects on (enum-like settings). */
export function appearanceToDataAttrs(a: AppearanceSettings, theme: ResolvedTheme): Record<string, string> {
  return {
    'data-dc-theme': theme,
    'data-dc-bubble': a.bubbleStyle,
    'data-dc-colormode': a.speakerColorMode,
    'data-dc-interim': a.interimStyle,
    'data-dc-timestamps': a.timestamps,
    'data-dc-mode': a.displayMode,
    'data-dc-names': a.showNames ? 'on' : 'off',
    'data-dc-lowconf': a.lowConfidenceUnderline ? 'on' : 'off',
  };
}

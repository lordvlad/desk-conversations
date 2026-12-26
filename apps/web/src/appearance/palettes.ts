import type { SpeakerPalette } from '@dc/core';

/** 8 colours each. Okabe–Ito is the colour-blind-safe default (the black entry is replaced by grey so bubbles stay visible on dark). */
export const PALETTES: Record<SpeakerPalette, readonly string[]> = {
  'okabe-ito': ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7', '#999999'],
  bright: ['#E6194B', '#3CB44B', '#4363D8', '#F58231', '#911EB4', '#42D4F4', '#F032E6', '#BFEF45'],
  pastel: ['#FBB4AE', '#B3CDE3', '#CCEBC5', '#DECBE4', '#FED9A6', '#FFFFCC', '#E5D8BD', '#FDDAEC'],
};
export const PALETTE_SIZE = 8;

const hex = (h: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h);
  if (!m) return undefined;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/** WCAG relative luminance of `#rrggbb` (0 for invalid input). */
export function luminance(color: string): number {
  const rgb = hex(color);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever has the higher contrast against `bg`. */
export function readableTextColor(bg: string): '#000000' | '#ffffff' {
  return contrastRatio(bg, '#000000') >= contrastRatio(bg, '#ffffff') ? '#000000' : '#ffffff';
}

/** `palette:3` → index 3, otherwise undefined. */
export function paletteIndex(color: string): number | undefined {
  const m = /^palette:(\d+)$/.exec(color);
  return m ? Number(m[1]) % PALETTE_SIZE : undefined;
}

import { paletteIndex, readableTextColor } from '../../appearance/palettes';

export type SpeakerColors = { bg: string; fg: string };

/** Neutral grey used for unknown speakers; defined per theme in `transcript.css`. */
export const UNKNOWN_COLORS: SpeakerColors = { bg: 'var(--dc-unknown-bg)', fg: 'var(--dc-unknown-fg)' };

const HEX3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX6 = /^#[0-9a-f]{6}$/i;

/**
 * Participant colour (`palette:<n>` or `#rrggbb`/`#rgb`) → CSS colour values. Palette entries are references to the
 * `--dc-speaker-N-*` variables, so palette changes in the appearance settings restyle bubbles without re-rendering.
 */
export function speakerColors(color: string | undefined): SpeakerColors {
  if (!color) return UNKNOWN_COLORS;
  const idx = paletteIndex(color);
  if (idx !== undefined) return { bg: `var(--dc-speaker-${idx}-bg)`, fg: `var(--dc-speaker-${idx}-fg)` };
  const short = HEX3.exec(color);
  const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : color;
  if (!HEX6.test(hex)) return UNKNOWN_COLORS;
  return { bg: hex.toLowerCase(), fg: readableTextColor(hex) };
}

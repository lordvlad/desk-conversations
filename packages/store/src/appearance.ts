import type {
  AppearanceSettings,
  AutoScrollMode,
  BackgroundType,
  BubbleStyle,
  DisplayMode,
  FontFamilySetting,
  InterimStyle,
  SpeakerColorMode,
  SpeakerPalette,
  ThemeSetting,
  TimestampMode,
} from '@dc/core';

// ───────────────────────── defaults & limits (§7.3) ─────────────────────────

export const defaultAppearance: AppearanceSettings = {
  theme: 'system',
  displayMode: 'bubbles',
  // designed by the Braille Institute for low-vision readers: unambiguous letter shapes
  fontFamily: 'atkinson',
  customGoogleFont: '',
  customFontAssetId: '',
  fontSize: 22,
  lineHeight: 1.4,
  letterSpacing: 0,
  fontWeight: 400,
  bubbleStyle: 'rounded',
  bubblePadding: 12,
  bubbleMaxWidth: 85,
  bubbleRadius: 16,
  speakerPalette: 'okabe-ito',
  speakerColorMode: 'tint',
  showNames: true,
  backgroundType: 'solid',
  backgroundColor: '',
  gradientFrom: '#1e3a5f',
  gradientTo: '#0b1020',
  gradientAngle: 160,
  backgroundImageAssetId: '',
  backgroundOpacity: 1,
  interimStyle: 'dim',
  lowConfidenceUnderline: false,
  timestamps: 'off',
  autoScroll: 'pause-on-scroll',
  bigCaptionLines: 3,
  bigCaptionSize: 64,
};

export type NumericLimit = { min: number; max: number; step?: number };

/** Inclusive ranges per numeric appearance field, matching the ranges documented in `AppearanceSettings`. */
export const APPEARANCE_LIMITS = {
  fontSize: { min: 14, max: 120 },
  lineHeight: { min: 1, max: 2.5 },
  letterSpacing: { min: -0.05, max: 0.3 },
  fontWeight: { min: 300, max: 900, step: 100 },
  bubblePadding: { min: 4, max: 40 },
  bubbleMaxWidth: { min: 40, max: 100 },
  bubbleRadius: { min: 0, max: 40 },
  gradientAngle: { min: 0, max: 360 },
  backgroundOpacity: { min: 0, max: 1 },
  bigCaptionLines: { min: 1, max: 3, step: 1 },
  bigCaptionSize: { min: 32, max: 240 },
} as const satisfies Partial<Record<keyof AppearanceSettings, NumericLimit>>;

const ENUMS = {
  theme: ['light', 'dark', 'system', 'hc-light', 'hc-dark'] satisfies ThemeSetting[],
  displayMode: ['bubbles', 'script', 'big'] satisfies DisplayMode[],
  fontFamily: [
    'system',
    'atkinson',
    'inter',
    'lexend',
    'opendyslexic',
    'mono',
    'custom-google',
    'custom-local',
  ] satisfies FontFamilySetting[],
  bubbleStyle: ['rounded', 'square', 'borderless', 'outline'] satisfies BubbleStyle[],
  speakerPalette: ['okabe-ito', 'bright', 'pastel'] satisfies SpeakerPalette[],
  speakerColorMode: ['tint', 'fill', 'accent-bar'] satisfies SpeakerColorMode[],
  backgroundType: ['solid', 'gradient', 'image'] satisfies BackgroundType[],
  interimStyle: ['italic', 'dim', 'dotted', 'hidden'] satisfies InterimStyle[],
  timestamps: ['off', 'turn', 'bubble'] satisfies TimestampMode[],
  autoScroll: ['always', 'pause-on-scroll'] satisfies AutoScrollMode[],
} as const;

/** Allowed values per enum-typed appearance field (for UI pickers). */
export const APPEARANCE_OPTIONS = ENUMS;

const MAX_NAME_LENGTH = 200;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// ───────────────────────── sanitising ─────────────────────────

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function pickNumber(value: unknown, limit: NumericLimit, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  let v = Math.min(limit.max, Math.max(limit.min, value));
  if (limit.step) {
    v = limit.min + Math.round((v - limit.min) / limit.step) * limit.step;
    v = Math.min(limit.max, Math.max(limit.min, v));
  }
  return v;
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_NAME_LENGTH) : fallback;
}

/** `#rrggbb` (lower-cased); `allowEmpty` additionally accepts `''` meaning "theme default". */
function pickColor(value: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (allowEmpty && v === '') return '';
  return HEX_COLOR.test(v) ? v.toLowerCase() : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merges `input` over the defaults. Unknown keys are dropped; wrongly typed, unknown-enum or malformed-colour values
 * fall back to the default; numerics are clamped into `APPEARANCE_LIMITS` (weight snaps to 100 steps, caption lines
 * to integers). Never throws; non-object input yields the defaults.
 */
export function sanitizeAppearance(input: unknown): AppearanceSettings {
  const d = defaultAppearance;
  const i: Record<string, unknown> = isRecord(input) ? input : {};
  const L = APPEARANCE_LIMITS;
  return {
    theme: pickEnum(i.theme, ENUMS.theme, d.theme),
    displayMode: pickEnum(i.displayMode, ENUMS.displayMode, d.displayMode),
    fontFamily: pickEnum(i.fontFamily, ENUMS.fontFamily, d.fontFamily),
    customGoogleFont: pickString(i.customGoogleFont, d.customGoogleFont),
    customFontAssetId: pickString(i.customFontAssetId, d.customFontAssetId),
    fontSize: pickNumber(i.fontSize, L.fontSize, d.fontSize),
    lineHeight: pickNumber(i.lineHeight, L.lineHeight, d.lineHeight),
    letterSpacing: pickNumber(i.letterSpacing, L.letterSpacing, d.letterSpacing),
    fontWeight: pickNumber(i.fontWeight, L.fontWeight, d.fontWeight),
    bubbleStyle: pickEnum(i.bubbleStyle, ENUMS.bubbleStyle, d.bubbleStyle),
    bubblePadding: pickNumber(i.bubblePadding, L.bubblePadding, d.bubblePadding),
    bubbleMaxWidth: pickNumber(i.bubbleMaxWidth, L.bubbleMaxWidth, d.bubbleMaxWidth),
    bubbleRadius: pickNumber(i.bubbleRadius, L.bubbleRadius, d.bubbleRadius),
    speakerPalette: pickEnum(i.speakerPalette, ENUMS.speakerPalette, d.speakerPalette),
    speakerColorMode: pickEnum(i.speakerColorMode, ENUMS.speakerColorMode, d.speakerColorMode),
    showNames: pickBool(i.showNames, d.showNames),
    backgroundType: pickEnum(i.backgroundType, ENUMS.backgroundType, d.backgroundType),
    backgroundColor: pickColor(i.backgroundColor, d.backgroundColor, true),
    gradientFrom: pickColor(i.gradientFrom, d.gradientFrom, false),
    gradientTo: pickColor(i.gradientTo, d.gradientTo, false),
    gradientAngle: pickNumber(i.gradientAngle, L.gradientAngle, d.gradientAngle),
    backgroundImageAssetId: pickString(i.backgroundImageAssetId, d.backgroundImageAssetId),
    backgroundOpacity: pickNumber(i.backgroundOpacity, L.backgroundOpacity, d.backgroundOpacity),
    interimStyle: pickEnum(i.interimStyle, ENUMS.interimStyle, d.interimStyle),
    lowConfidenceUnderline: pickBool(i.lowConfidenceUnderline, d.lowConfidenceUnderline),
    timestamps: pickEnum(i.timestamps, ENUMS.timestamps, d.timestamps),
    autoScroll: pickEnum(i.autoScroll, ENUMS.autoScroll, d.autoScroll),
    bigCaptionLines: pickNumber(i.bigCaptionLines, L.bigCaptionLines, d.bigCaptionLines) as 1 | 2 | 3,
    bigCaptionSize: pickNumber(i.bigCaptionSize, L.bigCaptionSize, d.bigCaptionSize),
  };
}

/** True when `input` is a plain object that carries at least one known appearance key. */
export function looksLikeAppearance(input: unknown): boolean {
  return isRecord(input) && Object.keys(defaultAppearance).some((k) => k in input);
}

// ───────────────────────── built-in presets ─────────────────────────

export type BuiltinPreset = { id: string; nameKey: string; appearance: AppearanceSettings };

export const BUILTIN_PRESETS: BuiltinPreset[] = [
  { id: 'default', nameKey: 'appearance:presets.default', appearance: { ...defaultAppearance } },
  {
    id: 'high-contrast',
    nameKey: 'appearance:presets.highContrast',
    appearance: {
      ...defaultAppearance,
      theme: 'hc-dark',
      fontSize: 32,
      fontWeight: 700,
      bubbleStyle: 'square',
      speakerColorMode: 'accent-bar',
      interimStyle: 'italic',
    },
  },
  {
    id: 'dyslexia',
    nameKey: 'appearance:presets.dyslexia',
    appearance: {
      ...defaultAppearance,
      fontFamily: 'opendyslexic',
      lineHeight: 1.8,
      letterSpacing: 0.08,
    },
  },
  {
    id: 'lecture-big',
    nameKey: 'appearance:presets.lectureBig',
    appearance: {
      ...defaultAppearance,
      displayMode: 'script',
      fontSize: 28,
      timestamps: 'turn',
    },
  },
];

// ───────────────────────── preset file format ─────────────────────────

export const PRESET_FILE_FORMAT = 'desk-conversations-presets';
export const PRESET_FILE_VERSION = 1;

export type PresetEntry = { name: string; appearance: AppearanceSettings };
export type PresetFile = { format: typeof PRESET_FILE_FORMAT; version: typeof PRESET_FILE_VERSION; presets: PresetEntry[] };

export type PresetFormatErrorCode = 'invalid-json' | 'wrong-format' | 'unsupported-version' | 'empty';

export class PresetFormatError extends Error {
  readonly code: PresetFormatErrorCode;
  constructor(code: PresetFormatErrorCode, message?: string) {
    super(message ?? `Invalid preset file: ${code}`);
    this.name = 'PresetFormatError';
    this.code = code;
  }
}

/** Name used when a bare `AppearanceSettings` object is imported (the store is i18n-free; the UI may rename). */
export const IMPORTED_PRESET_NAME = 'Imported preset';

export function serializePresets(presets: readonly PresetEntry[]): string {
  const file: PresetFile = {
    format: PRESET_FILE_FORMAT,
    version: PRESET_FILE_VERSION,
    presets: presets.map((p) => ({ name: p.name, appearance: sanitizeAppearance(p.appearance) })),
  };
  return JSON.stringify(file, null, 2);
}

function toEntry(raw: unknown): PresetEntry {
  if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name.trim() === '' || !isRecord(raw.appearance)) {
    throw new PresetFormatError('wrong-format', 'Preset entries need a non-empty "name" and an "appearance" object');
  }
  return { name: raw.name.trim().slice(0, MAX_NAME_LENGTH), appearance: sanitizeAppearance(raw.appearance) };
}

/**
 * Parses a preset file. Accepts the canonical `{format, version, presets}` document and, for convenience, a bare
 * `{name, appearance}` entry or a bare appearance object (named `IMPORTED_PRESET_NAME`). Every appearance is sanitised.
 */
export function parsePresetFile(text: string): PresetEntry[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PresetFormatError('invalid-json');
  }
  if (!isRecord(json)) throw new PresetFormatError('wrong-format');

  if ('format' in json) {
    if (json.format !== PRESET_FILE_FORMAT) throw new PresetFormatError('wrong-format');
    if (json.version !== PRESET_FILE_VERSION) throw new PresetFormatError('unsupported-version');
    if (!Array.isArray(json.presets)) throw new PresetFormatError('wrong-format');
    if (json.presets.length === 0) throw new PresetFormatError('empty');
    return json.presets.map(toEntry);
  }
  if ('appearance' in json) return [toEntry(json)];
  if (looksLikeAppearance(json)) return [{ name: IMPORTED_PRESET_NAME, appearance: sanitizeAppearance(json) }];
  throw new PresetFormatError('wrong-format');
}

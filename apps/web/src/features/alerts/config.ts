import { SOUND_CATEGORIES, defaultSoundSettings, type SchemeSetting, type Sensitivity, type SoundSettings } from '@dc/alerts';
import { settingsStore } from '@dc/store';
import { useSettings } from '../../state/hooks';

/** Settings namespaces (settingsStore extras, `alerts.*` — DESIGN §7.4, cross-slice contract). */
export const NAME_KEY = 'alerts.name';
export const SOUND_KEY = 'alerts.sound';
export const FLASH_KEY = 'alerts.flash';

export type NameAlertConfig = {
  enabled: boolean;
  /** how the user is called */
  name: string;
  /** nicknames, other spellings, "Mum" … */
  aliases: string[];
  /** `auto` follows the speech language of the session */
  scheme: SchemeSetting;
  sensitivity: Sensitivity;
  flash: boolean;
  vibrate: boolean;
  /** highlight the bubble the name was heard in */
  highlight: boolean;
};

export type SoundAlertConfig = {
  /** master switch: runs YAMNet (downloads ≈ 31 MB once) */
  enabled: boolean;
  categories: SoundSettings;
  /** flash/vibrate when an urgent category (alarm/siren) starts */
  flashUrgent: boolean;
  vibrateUrgent: boolean;
};

export type FlashMode = 'auto' | 'flash' | 'steady';
export type FlashConfig = {
  /** `auto` = flash, but a steady frame when the system asks for reduced motion */
  mode: FlashMode;
  /** `#rrggbb` */
  color: string;
};

export const DEFAULT_FLASH_COLOR = '#ffb000';

export const defaultNameConfig = (): NameAlertConfig => ({
  enabled: false,
  name: '',
  aliases: [],
  scheme: 'auto',
  sensitivity: 'balanced',
  flash: true,
  vibrate: true,
  highlight: true,
});

export const defaultSoundConfig = (): SoundAlertConfig => ({
  enabled: false,
  categories: defaultSoundSettings(),
  flashUrgent: true,
  vibrateUrgent: true,
});

export const defaultFlashConfig = (): FlashConfig => ({ mode: 'auto', color: DEFAULT_FLASH_COLOR });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);
const num = (v: unknown, min: number, max: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;

export const MAX_ALIASES = 20;
const MAX_NAME_LENGTH = 60;

export function sanitizeAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of value) {
    if (typeof a !== 'string') continue;
    const alias = a.trim().slice(0, MAX_NAME_LENGTH);
    const key = alias.toLocaleLowerCase();
    if (alias === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

export function sanitizeNameConfig(value: unknown): NameAlertConfig {
  const d = defaultNameConfig();
  const v = isRecord(value) ? value : {};
  return {
    enabled: bool(v.enabled, d.enabled),
    name: typeof v.name === 'string' ? v.name.trim().slice(0, MAX_NAME_LENGTH) : d.name,
    aliases: sanitizeAliases(v.aliases),
    scheme: oneOf(v.scheme, ['auto', 'double-metaphone', 'cologne', 'fuzzy'] as const, d.scheme),
    sensitivity: oneOf(v.sensitivity, ['strict', 'balanced', 'loose'] as const, d.sensitivity),
    flash: bool(v.flash, d.flash),
    vibrate: bool(v.vibrate, d.vibrate),
    highlight: bool(v.highlight, d.highlight),
  };
}

export function sanitizeSoundConfig(value: unknown): SoundAlertConfig {
  const d = defaultSoundConfig();
  const v = isRecord(value) ? value : {};
  const cats = isRecord(v.categories) ? v.categories : {};
  const categories = defaultSoundSettings();
  for (const def of SOUND_CATEGORIES) {
    const c = isRecord(cats[def.id]) ? (cats[def.id] as Record<string, unknown>) : {};
    categories[def.id] = {
      enabled: bool(c.enabled, def.defaultEnabled),
      threshold: num(c.threshold, 0.05, 0.95, def.defaultThreshold),
      holdMs: num(c.holdMs, 1000, 120_000, def.defaultHoldMs),
    };
  }
  return {
    enabled: bool(v.enabled, d.enabled),
    categories,
    flashUrgent: bool(v.flashUrgent, d.flashUrgent),
    vibrateUrgent: bool(v.vibrateUrgent, d.vibrateUrgent),
  };
}

export function sanitizeFlashConfig(value: unknown): FlashConfig {
  const d = defaultFlashConfig();
  const v = isRecord(value) ? value : {};
  return {
    mode: oneOf(v.mode, ['auto', 'flash', 'steady'] as const, d.mode),
    color: typeof v.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.color) ? v.color.toLowerCase() : d.color,
  };
}

export const getNameConfig = (): NameAlertConfig => sanitizeNameConfig(settingsStore.getState().extras[NAME_KEY]);
export const getSoundConfig = (): SoundAlertConfig => sanitizeSoundConfig(settingsStore.getState().extras[SOUND_KEY]);
export const getFlashConfig = (): FlashConfig => sanitizeFlashConfig(settingsStore.getState().extras[FLASH_KEY]);

export const setNameConfig = (patch: Partial<NameAlertConfig>): void =>
  settingsStore.getState().setExtra(NAME_KEY, { ...getNameConfig(), ...patch });
export const setSoundConfig = (patch: Partial<SoundAlertConfig>): void =>
  settingsStore.getState().setExtra(SOUND_KEY, { ...getSoundConfig(), ...patch });
export const setFlashConfig = (patch: Partial<FlashConfig>): void =>
  settingsStore.getState().setExtra(FLASH_KEY, { ...getFlashConfig(), ...patch });

// React hooks: select the raw extra (stable identity) and sanitise outside the selector.
export function useNameConfig(): NameAlertConfig {
  const raw = useSettings((s) => s.extras[NAME_KEY]);
  return sanitizeNameConfig(raw);
}
export function useSoundConfig(): SoundAlertConfig {
  const raw = useSettings((s) => s.extras[SOUND_KEY]);
  return sanitizeSoundConfig(raw);
}
export function useFlashConfig(): FlashConfig {
  const raw = useSettings((s) => s.extras[FLASH_KEY]);
  return sanitizeFlashConfig(raw);
}

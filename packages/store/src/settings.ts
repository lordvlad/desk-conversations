import type { AppearanceSettings } from '@dc/core';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { defaultAppearance, sanitizeAppearance } from './appearance';

export const SETTINGS_KEY = 'dc.settings.v1';
/** Plain mirror of `uiLanguage`, readable synchronously by i18n before anything else loads. */
export const UI_LANGUAGE_KEY = 'dc.uiLanguage';
export const SETTINGS_VERSION = 2;

export type UiLanguage = 'auto' | 'de' | 'en';
export const UI_LANGUAGES: readonly UiLanguage[] = ['auto', 'de', 'en'];

export type AudioSettings = {
  deviceId?: string;
  /**
   * Browser audio processing for the capture stream. Defaults suit a *room microphone in a conversation*:
   * echo cancellation and noise suppression are OFF (they gate/duck distant or overlapping speakers and mangle the
   * spectral detail that speaker identification relies on), auto-gain is ON (quiet far-field voices get lifted).
   */
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
};

/** The persisted part of the settings. */
export type SettingsData = {
  uiLanguage: UiLanguage;
  appearance: AppearanceSettings;
  activePresetId: string | null;
  engineId: string;
  engineConfigs: Record<string, Record<string, unknown>>;
  /** BCP-47; `null` = derive from the UI locale */
  speechLanguage: string | null;
  historyEnabled: boolean;
  keepAwake: boolean;
  recordingConsentReminder: boolean;
  /** user vocabulary (names, jargon) for engine biasing */
  userTerms: string[];
  audio: AudioSettings;
  /** free-form namespaced settings for later phases (`<phase>.<name>` keys) */
  extras: Record<string, unknown>;
};

export type SettingsActions = {
  /** merges a patch into the appearance (sanitised) */
  setAppearance(patch: Partial<AppearanceSettings>): void;
  /** replaces the whole appearance, e.g. when applying a preset (`presetId` becomes the active preset) */
  replaceAppearance(appearance: AppearanceSettings, presetId?: string | null): void;
  setUiLanguage(language: UiLanguage): void;
  /** shallow-merges top-level fields; every provided field is sanitised */
  update(patch: Partial<SettingsData>): void;
  reset(): void;
  getExtra<T>(key: string, fallback: T): T;
  /** `undefined` removes the key */
  setExtra(key: string, value: unknown): void;
};

export type SettingsState = SettingsData & SettingsActions;

export function defaultSettings(): SettingsData {
  return {
    uiLanguage: 'auto',
    appearance: { ...defaultAppearance },
    activePresetId: 'default',
    engineId: 'webspeech',
    engineConfigs: {},
    speechLanguage: null,
    historyEnabled: false,
    keepAwake: true,
    recordingConsentReminder: false,
    userTerms: [],
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    extras: {},
  };
}

// ───────────────────────── sanitising / migration ─────────────────────────

const MAX_TERMS = 500;
const MAX_TERM_LENGTH = 100;
const BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Own enumerable entries without `__proto__`, as a fresh object. */
function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (k !== '__proto__') out[k] = v;
  return out;
}

function sanitizeEngineConfigs(value: unknown): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (!isRecord(value)) return out;
  for (const [id, cfg] of Object.entries(value)) {
    if (id !== '__proto__' && isRecord(cfg)) out[id] = cloneRecord(cfg);
  }
  return out;
}

function sanitizeTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of value) {
    if (typeof t !== 'string') continue;
    const term = t.trim().slice(0, MAX_TERM_LENGTH);
    const key = term.toLocaleLowerCase();
    if (term === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

function sanitizeAudio(value: unknown, fallback: AudioSettings): AudioSettings {
  const v = isRecord(value) ? value : {};
  const out: AudioSettings = {
    echoCancellation: typeof v.echoCancellation === 'boolean' ? v.echoCancellation : fallback.echoCancellation,
    noiseSuppression: typeof v.noiseSuppression === 'boolean' ? v.noiseSuppression : fallback.noiseSuppression,
    autoGainControl: typeof v.autoGainControl === 'boolean' ? v.autoGainControl : fallback.autoGainControl,
  };
  if (typeof v.deviceId === 'string' && v.deviceId !== '') out.deviceId = v.deviceId;
  return out;
}

/** Coerces arbitrary input into a complete, valid `SettingsData` (missing/garbage fields get defaults). */
export function sanitizeSettings(input: unknown): SettingsData {
  const d = defaultSettings();
  const i: Record<string, unknown> = isRecord(input) ? input : {};
  return {
    uiLanguage: UI_LANGUAGES.includes(i.uiLanguage as UiLanguage) ? (i.uiLanguage as UiLanguage) : d.uiLanguage,
    appearance: sanitizeAppearance(i.appearance),
    activePresetId:
      typeof i.activePresetId === 'string' && i.activePresetId !== ''
        ? i.activePresetId
        : i.activePresetId === null
          ? null
          : d.activePresetId,
    engineId: typeof i.engineId === 'string' && i.engineId !== '' ? i.engineId : d.engineId,
    engineConfigs: sanitizeEngineConfigs(i.engineConfigs),
    speechLanguage: typeof i.speechLanguage === 'string' && BCP47.test(i.speechLanguage) ? i.speechLanguage : null,
    historyEnabled: typeof i.historyEnabled === 'boolean' ? i.historyEnabled : d.historyEnabled,
    keepAwake: typeof i.keepAwake === 'boolean' ? i.keepAwake : d.keepAwake,
    recordingConsentReminder:
      typeof i.recordingConsentReminder === 'boolean' ? i.recordingConsentReminder : d.recordingConsentReminder,
    userTerms: sanitizeTerms(i.userTerms),
    audio: sanitizeAudio(i.audio, d.audio),
    extras: isRecord(i.extras) ? cloneRecord(i.extras) : {},
  };
}

/** Appearance defaults of settings version 1 that version 2 changed. */
const V1_APPEARANCE_DEFAULTS: Record<string, unknown> = {
  fontFamily: 'system',
  speakerColorMode: 'fill',
  interimStyle: 'italic',
  bigCaptionLines: 2,
  bigCaptionSize: 96,
};

/**
 * Upgrades a persisted payload to the current `SettingsData` (the final sanitising pass also tolerates garbage).
 * v2: values still equal to an old default were never chosen, so they follow the new default. Only for the
 * `default` preset; another preset is an explicit choice.
 */
export function migrateSettings(persisted: unknown, fromVersion: number): SettingsData {
  if (fromVersion < 2 && isRecord(persisted) && isRecord(persisted.appearance)) {
    if (persisted.activePresetId === undefined || persisted.activePresetId === 'default') {
      const appearance = Object.fromEntries(
        Object.entries(persisted.appearance).filter(([key, value]) => V1_APPEARANCE_DEFAULTS[key] !== value),
      );
      return sanitizeSettings({ ...persisted, appearance });
    }
  }
  return sanitizeSettings(persisted);
}

// ───────────────────────── persistence helpers ─────────────────────────

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `localStorage` if it exists and is accessible (it throws in some privacy modes), else `null`. */
export function getLocalStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

/** Synchronous read of the mirrored UI language for i18n bootstrap. Never throws. */
export function readUiLanguage(storage: StorageLike | null = getLocalStorage()): UiLanguage {
  try {
    const v = storage?.getItem(UI_LANGUAGE_KEY);
    return UI_LANGUAGES.includes(v as UiLanguage) ? (v as UiLanguage) : 'auto';
  } catch {
    return 'auto';
  }
}

function readPersisted(storage: StorageLike | null): SettingsData | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const version = typeof parsed.version === 'number' ? parsed.version : 0;
    return migrateSettings(parsed.state, version);
  } catch {
    return null;
  }
}

const DATA_KEYS = Object.keys(defaultSettings()) as (keyof SettingsData)[];

function pickData(state: SettingsData): SettingsData {
  const out: Record<string, unknown> = {};
  for (const k of DATA_KEYS) out[k] = state[k];
  return out as SettingsData;
}

export type SettingsStoreOptions = {
  /** default: `localStorage` when available; `null` disables persistence */
  storage?: StorageLike | null;
  /** target of the cross-tab `storage` event; default `globalThis` when it supports events, `null` disables */
  eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
};

export type SettingsStore = StoreApi<SettingsState> & {
  /** re-reads storage (also done automatically on cross-tab `storage` events) */
  rehydrate(): void;
  /** detaches the persistence subscription and the cross-tab listener */
  dispose(): void;
};

export function createSettingsStore(options: SettingsStoreOptions = {}): SettingsStore {
  const storage = options.storage === undefined ? getLocalStorage() : options.storage;
  const target =
    options.eventTarget === undefined
      ? typeof (globalThis as { addEventListener?: unknown }).addEventListener === 'function'
        ? (globalThis as unknown as EventTarget)
        : null
      : options.eventTarget;

  const persisted = readPersisted(storage);
  const initial = persisted ?? defaultSettings();
  // the mirror key is authoritative-by-fallback only when there is no settings blob yet
  if (!persisted) initial.uiLanguage = readUiLanguage(storage);

  const store = createStore<SettingsState>()((set, get) => {
    const patchData = (patch: Partial<SettingsData>) => set(sanitizeSettings({ ...pickData(get()), ...patch }));
    return {
      ...initial,
      setAppearance: (patch) => patchData({ appearance: sanitizeAppearance({ ...get().appearance, ...patch }) }),
      replaceAppearance: (appearance, presetId = null) =>
        patchData({ appearance: sanitizeAppearance(appearance), activePresetId: presetId }),
      setUiLanguage: (uiLanguage) => patchData({ uiLanguage }),
      update: (patch) => patchData(patch),
      reset: () => set(defaultSettings()),
      getExtra: <T>(key: string, fallback: T): T => {
        const extras = get().extras;
        return Object.prototype.hasOwnProperty.call(extras, key) ? (extras[key] as T) : fallback;
      },
      setExtra: (key, value) => {
        if (key === '__proto__') return;
        const extras = cloneRecord(get().extras);
        if (value === undefined) delete extras[key];
        else extras[key] = value;
        set({ extras });
      },
    };
  });

  let hydrating = false;
  const persist = (state: SettingsState) => {
    if (!storage || hydrating) return;
    try {
      storage.setItem(SETTINGS_KEY, JSON.stringify({ version: SETTINGS_VERSION, state: pickData(state) }));
    } catch {
      // quota exceeded / storage disabled: settings stay in memory for this session
    }
    try {
      storage.setItem(UI_LANGUAGE_KEY, state.uiLanguage);
    } catch {
      // same as above
    }
  };

  const rehydrate = () => {
    const data = readPersisted(storage);
    if (!data) return;
    hydrating = true;
    try {
      store.setState(data);
    } finally {
      hydrating = false;
    }
  };

  const onStorage = (e: Event) => {
    const key = (e as { key?: string | null }).key;
    // `key === null` = storage.clear() in another tab
    if (key === SETTINGS_KEY) rehydrate();
  };
  target?.addEventListener('storage', onStorage);

  // keep the mirror in sync on startup even if nothing changes later
  let prev = store.getState();
  const unsubscribe = store.subscribe((state) => {
    if (state === prev) return;
    prev = state;
    persist(state);
  });
  if (storage && !persisted) {
    try {
      storage.setItem(UI_LANGUAGE_KEY, initial.uiLanguage);
    } catch {
      // ignore
    }
  }

  return Object.assign(store, {
    rehydrate,
    dispose: () => {
      unsubscribe();
      target?.removeEventListener('storage', onStorage);
    },
  });
}

export const settingsStore: SettingsStore = createSettingsStore();

export function getExtra<T>(key: string, fallback: T): T {
  return settingsStore.getState().getExtra(key, fallback);
}

export function setExtra(key: string, value: unknown): void {
  settingsStore.getState().setExtra(key, value);
}

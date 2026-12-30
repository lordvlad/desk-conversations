import { describe, expect, test } from 'bun:test';
import { defaultAppearance } from './appearance';
import {
  createSettingsStore,
  defaultSettings,
  migrateSettings,
  readUiLanguage,
  SETTINGS_KEY,
  SETTINGS_VERSION,
  UI_LANGUAGE_KEY,
  type StorageLike,
} from './settings';

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const make = (storage: StorageLike | null = new MemoryStorage()) => createSettingsStore({ storage, eventTarget: null });

describe('persistence', () => {
  test('defaults without storage, and mutations still work', () => {
    const s = make(null);
    expect(s.getState()).toMatchObject(defaultSettings());
    s.getState().update({ keepAwake: false });
    expect(s.getState().keepAwake).toBe(false);
  });

  test('round trip through storage', () => {
    const storage = new MemoryStorage();
    const a = make(storage);
    a.getState().update({
      engineId: 'deepgram',
      historyEnabled: true,
      speechLanguage: 'de-AT',
      userTerms: ['Kölner', 'Müller'],
      audio: { deviceId: 'dev1', echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      engineConfigs: { deepgram: { model: 'nova-3' } },
    });
    a.getState().setAppearance({ fontSize: 48 });
    a.getState().setExtra('p3.threshold', 0.7);
    a.getState().setUiLanguage('de');

    const b = make(storage);
    const { appearance, audio, ...rest } = b.getState();
    expect(appearance.fontSize).toBe(48);
    expect(audio).toEqual({ deviceId: 'dev1', echoCancellation: true, noiseSuppression: false, autoGainControl: false });
    expect(rest).toMatchObject({
      engineId: 'deepgram',
      historyEnabled: true,
      speechLanguage: 'de-AT',
      userTerms: ['Kölner', 'Müller'],
      engineConfigs: { deepgram: { model: 'nova-3' } },
      uiLanguage: 'de',
    });
    expect(b.getState().getExtra('p3.threshold', 0)).toBe(0.7);
  });

  test('actions are never persisted', () => {
    const storage = new MemoryStorage();
    make(storage).getState().update({ keepAwake: false });
    const saved = JSON.parse(storage.getItem(SETTINGS_KEY)!);
    expect(saved.version).toBe(SETTINGS_VERSION);
    expect(Object.values(saved.state).some((v) => typeof v === 'function')).toBe(false);
    expect(Object.keys(saved.state).sort()).toEqual(Object.keys(defaultSettings()).sort());
  });

  test('storage that throws never breaks the store', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {},
    };
    const s = make(throwing);
    s.getState().update({ keepAwake: false });
    expect(s.getState().keepAwake).toBe(false);
    expect(readUiLanguage(throwing)).toBe('auto');
  });
});

describe('migration and garbage tolerance', () => {
  test('unparseable or non-object blobs fall back to defaults', () => {
    for (const raw of ['{not json', 'null', '"str"', '[]', '{"version":1}']) {
      const storage = new MemoryStorage();
      storage.setItem(SETTINGS_KEY, raw);
      expect(make(storage).getState()).toMatchObject(defaultSettings());
    }
  });

  test('field-level garbage is repaired, valid siblings are kept', () => {
    const data = migrateSettings(
      {
        uiLanguage: 'fr',
        appearance: { fontSize: 5000, theme: 'nope' },
        engineId: '',
        engineConfigs: { ok: { a: 1 }, bad: 5, list: [1] },
        speechLanguage: 'not a locale!',
        historyEnabled: 'yes',
        keepAwake: false,
        userTerms: ['  Anna ', 'anna', '', 7, 'Bob'],
        audio: { deviceId: 5, echoCancellation: true },
        extras: [1, 2],
      },
      1,
    );
    expect(data.uiLanguage).toBe('auto');
    expect(data.appearance.fontSize).toBe(120);
    expect(data.appearance.theme).toBe(defaultAppearance.theme);
    expect(data.engineId).toBe('webspeech');
    expect(data.engineConfigs).toEqual({ ok: { a: 1 } });
    expect(data.speechLanguage).toBeNull();
    expect(data.historyEnabled).toBe(false);
    expect(data.keepAwake).toBe(false);
    expect(data.userTerms).toEqual(['Anna', 'Bob']);
    expect(data.audio).toEqual({ echoCancellation: true, noiseSuppression: false, autoGainControl: true });
    expect(data.extras).toEqual({});
  });

  test('v1 appearance: untouched old defaults follow the new ones, choices stay', () => {
    const appearance = { fontFamily: 'system', speakerColorMode: 'accent-bar', interimStyle: 'italic', bigCaptionSize: 120 };
    const migrated = migrateSettings({ activePresetId: 'default', appearance }, 1).appearance;
    expect(migrated).toMatchObject({ fontFamily: 'atkinson', speakerColorMode: 'accent-bar', interimStyle: 'dim', bigCaptionSize: 120 });
    // another preset is an explicit choice, and current-version data is never rewritten
    expect(migrateSettings({ activePresetId: 'high-contrast', appearance }, 1).appearance.interimStyle).toBe('italic');
    expect(migrateSettings({ activePresetId: 'default', appearance }, SETTINGS_VERSION).appearance.fontFamily).toBe('system');
  });

  test('older/unknown versions are accepted and sanitised', () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, JSON.stringify({ version: 0, state: { engineId: 'azure', future: 1 } }));
    const s = make(storage);
    expect(s.getState().engineId).toBe('azure');
    expect('future' in s.getState()).toBe(false);
  });

  test('room-mic audio defaults', () => {
    expect(make(null).getState().audio).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: true });
  });
});

describe('ui language mirror', () => {
  test('is written on change and readable synchronously', () => {
    const storage = new MemoryStorage();
    expect(readUiLanguage(storage)).toBe('auto');
    const s = make(storage);
    s.getState().setUiLanguage('de');
    expect(storage.getItem(UI_LANGUAGE_KEY)).toBe('de');
    expect(readUiLanguage(storage)).toBe('de');
    s.getState().update({ uiLanguage: 'en' });
    expect(readUiLanguage(storage)).toBe('en');
    s.getState().reset();
    expect(readUiLanguage(storage)).toBe('auto');
  });

  test('an invalid mirror value reads as auto; a mirror without settings blob seeds the store', () => {
    const storage = new MemoryStorage();
    storage.setItem(UI_LANGUAGE_KEY, 'klingon');
    expect(readUiLanguage(storage)).toBe('auto');
    storage.setItem(UI_LANGUAGE_KEY, 'en');
    expect(make(storage).getState().uiLanguage).toBe('en');
  });
});

describe('actions', () => {
  test('setAppearance merges and sanitises; replaceAppearance sets the active preset', () => {
    const s = make(null);
    s.getState().setAppearance({ fontSize: 1, theme: 'dark' });
    expect(s.getState().appearance).toEqual({ ...defaultAppearance, fontSize: 14, theme: 'dark' });
    s.getState().setAppearance({ lineHeight: 2 });
    expect(s.getState().appearance.theme).toBe('dark');
    s.getState().replaceAppearance({ ...defaultAppearance, fontSize: 30 }, 'lecture-big');
    expect(s.getState().appearance.fontSize).toBe(30);
    expect(s.getState().appearance.theme).toBe('system');
    expect(s.getState().activePresetId).toBe('lecture-big');
  });

  test('extras: get with fallback, set, delete', () => {
    const s = make(null);
    expect(s.getState().getExtra('p4.x', 'fb')).toBe('fb');
    s.getState().setExtra('p4.x', { a: 1 });
    expect(s.getState().getExtra<unknown>('p4.x', null)).toEqual({ a: 1 });
    s.getState().setExtra('p4.x', undefined);
    expect(s.getState().getExtra('p4.x', 'fb')).toBe('fb');
  });

  test('reset restores defaults but keeps actions', () => {
    const s = make(null);
    s.getState().update({ engineId: 'x', userTerms: ['a'] });
    s.getState().reset();
    expect(s.getState()).toMatchObject(defaultSettings());
    expect(typeof s.getState().update).toBe('function');
  });
});

describe('cross-tab sync', () => {
  test('a storage event for the settings key rehydrates without writing back', () => {
    const storage = new MemoryStorage();
    const listeners = new Set<(e: Event) => void>();
    const eventTarget = {
      addEventListener: (_: string, l: EventListenerOrEventListenerObject) => listeners.add(l as (e: Event) => void),
      removeEventListener: (_: string, l: EventListenerOrEventListenerObject) => listeners.delete(l as (e: Event) => void),
    };
    const tabA = createSettingsStore({ storage, eventTarget });
    const writes: string[] = [];
    const spyStorage: StorageLike = {
      getItem: (k) => storage.getItem(k),
      setItem: (k, v) => {
        writes.push(k);
        storage.setItem(k, v);
      },
      removeItem: (k) => storage.removeItem(k),
    };
    const tabB = createSettingsStore({ storage: spyStorage, eventTarget });

    tabA.getState().update({ engineId: 'azure' });
    writes.length = 0;
    for (const l of listeners) l({ key: SETTINGS_KEY } as unknown as Event);
    expect(tabB.getState().engineId).toBe('azure');
    expect(writes).toEqual([]);

    tabA.getState().update({ engineId: 'google' });
    for (const l of listeners) l({ key: 'unrelated' } as unknown as Event);
    expect(tabB.getState().engineId).toBe('azure');

    tabB.dispose();
    expect(listeners.size).toBe(1);
  });
});

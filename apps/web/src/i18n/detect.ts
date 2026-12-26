/** §7.5 locale resolution. Kept dependency-free so it can run before anything else. */
export type Locale = 'de' | 'en';
export type UiLanguagePref = 'auto' | Locale;

/** Same key the settings store mirrors `uiLanguage` into (plain string, readable synchronously). */
export const UI_LANGUAGE_KEY = 'dc.uiLanguage';

/** Explicit choice wins; otherwise a `de*` primary browser language means German, everything else English. */
export function resolveLocale(pref: string | null | undefined, navigatorLanguage: string | undefined): Locale {
  if (pref === 'de' || pref === 'en') return pref;
  return /^de(?:[-_]|$)/i.test(navigatorLanguage ?? '') ? 'de' : 'en';
}

/** Default speech language for a new session: the UI locale's region variant. */
export function speechLanguageForLocale(locale: Locale): string {
  return locale === 'de' ? 'de-DE' : 'en-US';
}

export function readStoredUiLanguage(): UiLanguagePref {
  try {
    const v = globalThis.localStorage?.getItem(UI_LANGUAGE_KEY);
    return v === 'de' || v === 'en' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

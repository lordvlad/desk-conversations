import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { settingsStore } from '@dc/store';
import { namespaces, resources, type EnglishResources } from '../generated/i18n';
import { readStoredUiLanguage, resolveLocale, speechLanguageForLocale, type Locale } from './detect';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: EnglishResources;
    returnNull: false;
  }
}

export function currentLocale(): Locale {
  return i18next.language === 'de' ? 'de' : 'en';
}

/** Speech language to use when the user hasn't picked one: `settings.speechLanguage` or the UI locale's region variant. */
export function defaultSpeechLanguage(): string {
  return settingsStore.getState().speechLanguage ?? speechLanguageForLocale(currentLocale());
}

function apply(locale: Locale) {
  if (i18next.language !== locale) void i18next.changeLanguage(locale);
  document.documentElement.lang = locale;
}

/** Initialises i18next synchronously (catalogs are bundled) and keeps it in sync with the settings store. */
export function initI18n(): typeof i18next {
  const locale = resolveLocale(readStoredUiLanguage(), navigator.language);
  void i18next.use(initReactI18next).init({
    lng: locale,
    fallbackLng: 'en',
    supportedLngs: ['en', 'de'],
    ns: [...namespaces],
    defaultNS: 'common',
    resources,
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  document.documentElement.lang = locale;
  settingsStore.subscribe((s, prev) => {
    if (s.uiLanguage !== prev.uiLanguage) apply(resolveLocale(s.uiLanguage, navigator.language));
  });
  return i18next;
}

export { i18next };
export { resolveLocale, speechLanguageForLocale } from './detect';
export type { Locale, UiLanguagePref } from './detect';

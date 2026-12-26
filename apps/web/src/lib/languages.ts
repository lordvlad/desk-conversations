/** Curated BCP-47 speech languages offered per session (names in their own language, so they are readable by speakers). */
export type SpeechLanguage = { tag: string; nativeName: string };

export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = [
  { tag: 'de-DE', nativeName: 'Deutsch (Deutschland)' },
  { tag: 'de-AT', nativeName: 'Deutsch (Österreich)' },
  { tag: 'de-CH', nativeName: 'Deutsch (Schweiz)' },
  { tag: 'en-US', nativeName: 'English (US)' },
  { tag: 'en-GB', nativeName: 'English (UK)' },
  { tag: 'en-AU', nativeName: 'English (Australia)' },
  { tag: 'en-IN', nativeName: 'English (India)' },
  { tag: 'fr-FR', nativeName: 'Français (France)' },
  { tag: 'es-ES', nativeName: 'Español (España)' },
  { tag: 'it-IT', nativeName: 'Italiano (Italia)' },
  { tag: 'nl-NL', nativeName: 'Nederlands (Nederland)' },
  { tag: 'pt-BR', nativeName: 'Português (Brasil)' },
  { tag: 'pl-PL', nativeName: 'Polski (Polska)' },
  { tag: 'tr-TR', nativeName: 'Türkçe (Türkiye)' },
  { tag: 'ru-RU', nativeName: 'Русский (Россия)' },
  { tag: 'uk-UA', nativeName: 'Українська (Україна)' },
  { tag: 'sv-SE', nativeName: 'Svenska (Sverige)' },
  { tag: 'da-DK', nativeName: 'Dansk (Danmark)' },
  { tag: 'nb-NO', nativeName: 'Norsk bokmål (Norge)' },
  { tag: 'fi-FI', nativeName: 'Suomi (Suomi)' },
  { tag: 'cs-CZ', nativeName: 'Čeština (Česko)' },
  { tag: 'ar-SA', nativeName: 'العربية (السعودية)' },
  { tag: 'hi-IN', nativeName: 'हिन्दी (भारत)' },
  { tag: 'ja-JP', nativeName: '日本語 (日本)' },
  { tag: 'ko-KR', nativeName: '한국어 (대한민국)' },
  { tag: 'zh-CN', nativeName: '中文 (简体)' },
];

const byLowerTag: Record<string, SpeechLanguage> = Object.fromEntries(SPEECH_LANGUAGES.map((l) => [l.tag.toLowerCase(), l]));

/** Case-insensitive lookup; `en_us` style underscores are accepted. */
export function findSpeechLanguage(tag: string | null | undefined): SpeechLanguage | undefined {
  if (!tag) return undefined;
  return byLowerTag[tag.trim().replace('_', '-').toLowerCase()];
}

/** Human label for any tag: the curated native name, else the tag itself. */
export function speechLanguageLabel(tag: string): string {
  return findSpeechLanguage(tag)?.nativeName ?? tag;
}

export type LanguageOption = { value: string; label: string };

/**
 * Select options for the curated list. A `current` tag outside the list (e.g. set from settings or an older
 * version) is kept as an extra option, so the Select never shows an empty value for a valid setting.
 */
export function speechLanguageOptions(current?: string | null): LanguageOption[] {
  const options = SPEECH_LANGUAGES.map((l) => ({ value: l.tag, label: l.nativeName }));
  if (current && !findSpeechLanguage(current)) options.unshift({ value: current, label: current });
  return options;
}

/** Normalises a stored tag to the curated spelling when it matches case-insensitively. */
export function canonicalSpeechLanguage(tag: string): string {
  return findSpeechLanguage(tag)?.tag ?? tag;
}

import i18next from 'i18next';

/**
 * `unavailableReason().message` text: the localized `engines:reasons.<code>` entry (merged in from `native.json`)
 * when i18n is up, else the English fallback. The engine card also looks the code up itself; this covers the
 * places that show the raw message (e.g. the home screen's compatibility list).
 */
export function reasonMessage(code: string, fallback: string, params?: Record<string, string>): string {
  const key = `engines:reasons.${code}`;
  if (!i18next.isInitialized || !i18next.exists(key)) return fallback;
  return (i18next.t as unknown as (k: string, o?: object) => string)(key, params);
}

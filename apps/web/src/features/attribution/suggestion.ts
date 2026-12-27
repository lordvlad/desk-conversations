import type { Suggestion } from '@dc/analysis';

export type SuggestionAction = 'now' | 'ok' | 'later' | 'notThisSession';

export type SuggestionView = {
  /** hint about the recording conditions (move the phone / reduce noise) */
  environment?: 'level' | 'noise' | 'generic';
  /** the retrain question; absent when the suggestion is environment-only or recommends joining by QR instead */
  question?: 'uncertain' | 'corrections' | 'newCluster';
  /** the previous round did not help: recommend join-by-QR for the involved people */
  qr: boolean;
  /** buttons in display order; `now` starts the quick round, `ok` acknowledges (answers "dismissed") */
  actions: SuggestionAction[];
  /** the `now` button is a deliberate second choice ("Retrain anyway") */
  nowIsFallback: boolean;
};

/** Decides which texts and buttons a re-training suggestion gets (§5.6 "Cause check" + "Effect tracking"). */
export function suggestionView(s: Suggestion): SuggestionView {
  const hasEnvironment = s.cause === 'environment' || s.cause === 'both';
  const environment = hasEnvironment ? (s.environment ?? 'generic') : undefined;
  const asksRetrain = (s.cause === 'retrain' || s.cause === 'both') && !s.recommendQr;
  const question: SuggestionView['question'] = asksRetrain
    ? s.trigger === 'corrections'
      ? 'corrections'
      : s.trigger === 'newCluster'
        ? 'newCluster'
        : 'uncertain'
    : undefined;
  const environmentOnly = hasEnvironment && s.cause === 'environment' && !s.recommendQr;
  const nowIsFallback = s.recommendQr || environmentOnly;
  const actions: SuggestionAction[] = environmentOnly ? ['ok', 'now', 'notThisSession'] : ['now', 'later', 'notThisSession'];
  return {
    ...(environment ? { environment } : {}),
    ...(question ? { question } : {}),
    qr: s.recommendQr,
    actions,
    nowIsFallback,
  };
}

/** "Anna ↔ Ben" for exactly two people (the confusable pair), otherwise a localised list ("Anna, Ben and Carl"). */
export function formatWho(names: readonly string[], locale: string): string {
  if (names.length === 2) return `${names[0]} ↔ ${names[1]}`;
  try {
    return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

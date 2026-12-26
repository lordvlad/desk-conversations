import type { CapabilityBadge } from '@dc/engines';

/** `de` matches `de-DE`; `de-AT` matches itself and bare `de`. Comparison ignores case and `_` vs `-`. */
export function languageMatches(supported: string, wanted: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/_/g, '-');
  const a = norm(supported);
  const b = norm(wanted);
  return a === b || a.split('-')[0] === b.split('-')[0] && (!a.includes('-') || !b.includes('-'));
}

/** Whether an engine's language list covers `wanted` (`'dynamic'` lists are assumed to be covered). */
export function supportsLanguage(languages: string[] | 'dynamic', wanted: string): boolean {
  return languages === 'dynamic' || languages.some((l) => languageMatches(l, wanted));
}

export type LanguageSummary =
  | { kind: 'dynamic' }
  | { kind: 'list'; total: number; sample: string[]; more: number };

/** Short summary for the card: all tags if few, otherwise the first `maxSample` plus the remaining count. */
export function languageSummary(languages: string[] | 'dynamic', maxSample = 6): LanguageSummary {
  if (languages === 'dynamic') return { kind: 'dynamic' };
  const sample = languages.slice(0, maxSample);
  return { kind: 'list', total: languages.length, sample, more: languages.length - sample.length };
}

export type BadgeTone = 'good' | 'warn' | 'neutral';

/** Colour tone per badge (Mantine colour names are chosen in the component); text always carries the meaning. */
export const BADGE_TONE: Record<CapabilityBadge, BadgeTone> = {
  offline: 'good',
  speakerLabels: 'good',
  needsKey: 'warn',
  needsOAuth: 'warn',
  needsRelay: 'warn',
  appOnly: 'warn',
  interim: 'good',
  guests: 'good',
  noGuests: 'neutral',
  wordTimestamps: 'neutral',
  sessionLimit: 'neutral',
};

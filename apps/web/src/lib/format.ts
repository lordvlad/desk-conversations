/** Locale-aware date/duration helpers (UI locale via `Intl`, never hand-built strings). */

export function formatDateTime(epochMs: number, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(epochMs);
}

export function formatDate(epochMs: number, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone }).format(epochMs);
}

/** `Conversation 26 Dec 2026, 14:05`: `render` wraps the formatted date into the localized title. */
export function defaultSessionTitle(
  render: (formattedDate: string) => string,
  epochMs: number,
  locale: string,
  timeZone?: string,
): string {
  return render(formatDateTime(epochMs, locale, timeZone));
}

export type DurationParts = { hours: number; minutes: number; seconds: number };

export function splitDuration(ms: number): DurationParts {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { hours: Math.floor(total / 3600), minutes: Math.floor(total / 60) % 60, seconds: total % 60 };
}

/**
 * "1 hr 5 min" / "12 min" / "40 sec" in the UI locale. Seconds are only shown below one minute,
 * minutes are rounded down (a 59 min 59 s call reads "59 min").
 */
export function formatDuration(ms: number, locale: string): string {
  const { hours, minutes, seconds } = splitDuration(ms);
  const unit = (value: number, u: 'hour' | 'minute' | 'second') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'short' }).format(value);
  if (hours > 0) return minutes > 0 ? `${unit(hours, 'hour')} ${unit(minutes, 'minute')}` : unit(hours, 'hour');
  if (minutes > 0) return unit(minutes, 'minute');
  return unit(seconds, 'second');
}

/** Wall-clock length of a stored session; `undefined` while it has no end (crashed / still running). */
export function sessionDurationMs(session: { startedAt: number; endedAt?: number }): number | undefined {
  if (session.endedAt === undefined) return undefined;
  return Math.max(0, session.endedAt - session.startedAt);
}

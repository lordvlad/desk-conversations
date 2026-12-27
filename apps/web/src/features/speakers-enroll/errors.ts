/** Failure categories of the enrollment flow; each has a localized text under `enrollment:errors.*`. */
export type EnrollErrorKind =
  | 'offline'
  | 'integrity'
  | 'micDenied'
  | 'micMissing'
  | 'micUnsupported'
  | 'saveFailed'
  | 'generic';

export type EnrollError = { kind: EnrollErrorKind; /** original technical message (shown as detail) */ detail?: string };

const nameOf = (e: unknown): string => (e as { name?: string } | null)?.name ?? '';
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : ((e as { message?: string } | null)?.message ?? ''));

/**
 * Classifies a thrown value from the microphone (`AudioSourceError` codes), the model download (`ModelIntegrityError`,
 * network failures — worker errors arrive as plain messages, so the text is checked too) or the store.
 */
export function classifyEnrollError(e: unknown, online: boolean = typeof navigator === 'undefined' || navigator.onLine !== false): EnrollError {
  const code = (e as { code?: string } | null)?.code;
  const detail = messageOf(e) || undefined;
  const base = (kind: EnrollErrorKind): EnrollError => (detail ? { kind, detail } : { kind });

  if (code === 'not-allowed') return base('micDenied');
  if (code === 'not-found' || code === 'no-audio-track') return base('micMissing');
  if (code === 'unsupported') return base('micUnsupported');

  const name = nameOf(e);
  if (name === 'NotAllowedError' || name === 'SecurityError') return base('micDenied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return base('micMissing');
  if (name === 'ModelIntegrityError' || /sha-?256|checksum|integrity|hash mismatch/i.test(detail ?? '')) return base('integrity');
  if (!online || /failed to fetch|networkerror|network error|load failed|offline|err_internet|timed? ?out|\b(502|503|504)\b/i.test(detail ?? '')) {
    return base('offline');
  }
  return base('generic');
}

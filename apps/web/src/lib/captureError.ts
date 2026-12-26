import type { TFunction } from 'i18next';
import errors from '../locales/en/errors.json';

export type CaptureErrorLike = { code?: string; scope?: 'audio' | 'engine'; message?: string };

type ErrorKey =
  | `audio.${keyof typeof errors.audio}`
  | `engine.${keyof typeof errors.engine}`
  | 'generic';

const hasKey = (table: object, code: string) => Object.hasOwn(table, code);

/**
 * `errors` namespace key for a capture failure (`CaptureError.code/scope` from `CaptionSession.start`, or the
 * `sessionStatus.error` of a running session). Unknown engine codes fall back to `engine.unknown`; unknown audio
 * codes to `generic`, which both interpolate `{{message}}`.
 */
export function captureErrorKey(scope: 'audio' | 'engine', code: string | undefined): ErrorKey {
  const c = code ?? '';
  if (scope === 'audio') return hasKey(errors.audio, c) ? (`audio.${c}` as ErrorKey) : 'generic';
  return hasKey(errors.engine, c) ? (`engine.${c}` as ErrorKey) : 'engine.unknown';
}

/** Localized, user-facing text for a capture failure. */
export function captureErrorMessage(t: TFunction<'errors'>, e: CaptureErrorLike): string {
  const key = captureErrorKey(e.scope ?? 'engine', e.code);
  return t(key, { message: e.message ?? e.code ?? '' });
}

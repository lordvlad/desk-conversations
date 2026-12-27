import type { TFunction } from 'i18next';
import errors from '../locales/en/errors.json';
import { resolveEngineErrorKey } from './engineErrors';

export type CaptureErrorLike = { code?: string; scope?: 'audio' | 'engine'; message?: string; engineId?: string };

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
export function captureErrorMessage(
  t: TFunction<'errors'>,
  e: CaptureErrorLike,
  /** i18n key lookup; enables the engine-specific texts (`<engineId>:errors.<code>`, `cloud:errors.<code>`) */
  exists?: (key: string) => boolean,
): string {
  if (exists && (e.scope ?? 'engine') === 'engine' && e.code) {
    const key = resolveEngineErrorKey(e.code, e.engineId, exists);
    if (key !== 'errors:engine.unknown' && !key.startsWith('errors:engine.')) {
      return (t as unknown as (k: string, o: object) => string)(key, { message: e.message ?? e.code });
    }
  }
  const key = captureErrorKey(e.scope ?? 'engine', e.code);
  return t(key, { message: e.message ?? e.code ?? '' });
}

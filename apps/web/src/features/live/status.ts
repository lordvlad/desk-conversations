import { resolveEngineErrorKey } from '../../lib/engineErrors';
import type { SessionStatus } from '../../session/status';

/** What the top bar shows: derived from the capture phase plus the per-source connection states. */
export type LiveStatus = 'idle' | 'starting' | 'live' | 'reconnecting' | 'paused' | 'stopping' | 'error';

export function liveStatus(s: Pick<SessionStatus, 'phase' | 'sources'>): LiveStatus {
  switch (s.phase) {
    case 'idle':
    case 'starting':
    case 'paused':
    case 'stopping':
    case 'error':
      return s.phase;
    case 'live': {
      const states = Object.values(s.sources).map((src) => src.state);
      if (states.includes('error')) return 'error';
      if (states.includes('reconnecting')) return 'reconnecting';
      if (states.includes('connecting')) return 'starting';
      return 'live';
    }
  }
}

/** Phases in which a session exists and can be paused/stopped. */
export const isRunning = (phase: SessionStatus['phase']): boolean => phase === 'live' || phase === 'paused';

export type ErrorMessageRef = { key: string; params: { message: string } };

/**
 * `errors:engine.<code>` / `errors:audio.<code>` for the error's scope, or the generic `errors:engine.unknown`
 * (which interpolates the raw message) when the catalog has no entry for the code.
 */
export function errorMessage(
  error: { code: string; message: string; scope: 'audio' | 'engine' },
  exists: (key: string) => boolean,
  /** the session's engine: its own `<engineId>:errors.<code>` / `cloud:errors.<code>` texts take precedence */
  engineId?: string,
): ErrorMessageRef {
  if (error.scope === 'engine') {
    return { key: resolveEngineErrorKey(error.code, engineId, exists), params: { message: error.message } };
  }
  const key = `errors:${error.scope}.${error.code}`;
  return { key: exists(key) ? key : 'errors:engine.unknown', params: { message: error.message } };
}

/** Seconds with one decimal in the UI locale ("0.8" / "0,8"), or `undefined` when there is no usable measurement. */
export function formatLatencySeconds(ms: number | undefined, locale: string): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1000);
}

/** dBFS (floor −100) → 0..1 meter fill; −60 dB and below is empty, 0 dB is full. */
export function meterFraction(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

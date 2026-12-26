import type { RuntimeEnv } from '@dc/core';
import type { Capability, SttEngine } from './types';

/** Picker badges (§4 "Engine picker UX"); each id maps to an i18n label in the `engines` namespace. */
export type CapabilityBadge =
  | 'offline'
  | 'speakerLabels'
  | 'needsKey'
  | 'needsOAuth'
  | 'needsRelay'
  | 'appOnly'
  | 'interim'
  | 'guests'
  | 'noGuests'
  | 'wordTimestamps'
  | 'sessionLimit';

/**
 * Badges for an engine card, in display order.
 *
 * - `needsKey` / `needsOAuth`: only when the engine cannot run without credentials (`'none'` ∉ `auth`);
 *   an engine accepting both an API key and OAuth is shown as `needsKey` only.
 * - `needsRelay`: the engine needs a token-mint/proxy backend, except in the native app which talks to the provider directly (§13).
 * - `appOnly`: not available in the browser at all.
 * - `guests` / `noGuests`: whether guest tracks can be transcribed (arbitrary track input and ≥2 parallel sessions).
 */
export function capabilityBadges(cap: Capability, env: RuntimeEnv): CapabilityBadge[] {
  const out: CapabilityBadge[] = [];
  const credentialsRequired = !cap.auth.includes('none');
  if (cap.offline) out.push('offline');
  if (cap.diarization !== 'none') out.push('speakerLabels');
  if (credentialsRequired && cap.auth.includes('apiKey')) out.push('needsKey');
  else if (credentialsRequired && cap.auth.includes('oauth')) out.push('needsOAuth');
  if (cap.backend !== 'never' && !env.isNative) out.push('needsRelay');
  if (!cap.platforms.includes('web')) out.push('appOnly');
  if (cap.interim) out.push('interim');
  out.push(cap.trackInput && cap.maxConcurrentSessions > 1 ? 'guests' : 'noGuests');
  if (cap.wordTimestamps) out.push('wordTimestamps');
  if (cap.maxSessionMinutes !== undefined) out.push('sessionLimit');
  return out;
}

export type EngineNeeds = {
  /** the source is a track that is not the default microphone (guest, tab audio) */
  trackInput?: boolean;
  /** number of parallel sessions required (one per guest track) */
  sessions?: number;
};

export type EngineIncompatibility = { code: string; message: string };

/**
 * Whether `engine` can serve the requested setup on this device; `reasons` explain a dimmed card.
 * Codes: `platform`, the engine's own `unavailableReason` code, `no-track-input`, `too-many-sessions`.
 */
export function engineCompatibility(
  engine: SttEngine,
  env: RuntimeEnv,
  needs: EngineNeeds = {},
): { ok: boolean; reasons: EngineIncompatibility[] } {
  const reasons: EngineIncompatibility[] = [];
  const cap = engine.capabilities(env);
  if (!cap.platforms.includes(env.platform)) {
    reasons.push({
      code: 'platform',
      message: `${engine.label} is not available on ${env.platform === 'web' ? 'the web' : env.platform}`,
    });
  }
  const unavailable = engine.unavailableReason?.(env);
  if (unavailable) reasons.push({ code: unavailable.code, message: unavailable.message });
  if (needs.trackInput && !cap.trackInput) {
    reasons.push({
      code: 'no-track-input',
      message: `${engine.label} can only listen to the default microphone on this device`,
    });
  }
  if (needs.sessions !== undefined && needs.sessions > cap.maxConcurrentSessions) {
    reasons.push({
      code: 'too-many-sessions',
      message: `${engine.label} supports ${cap.maxConcurrentSessions} parallel session(s), ${needs.sessions} needed`,
    });
  }
  return { ok: reasons.length === 0, reasons };
}

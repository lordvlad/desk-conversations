import type { TranscriptOp } from '@dc/store';

/** Application protocol spoken over the data channel between host and guest (JSON text). */
export const PROTOCOL_VERSION = 1;

/** What guests may see of the transcript (DESIGN §5.7 "Guests see"). */
export type SharingMode = 'whole' | 'fromJoin' | 'nothing';
export const SHARING_MODES: readonly SharingMode[] = ['whole', 'fromJoin', 'nothing'];

export type GuestToHost =
  | { t: 'probe'; v: number }
  | { t: 'hello'; v: number; guestId: string; name: string; color: string; listenerOnly: boolean; muted: boolean }
  | { t: 'mute'; muted: boolean }
  | { t: 'ping'; n: number }
  | { t: 'bye' };

export type HostInfo = {
  hostId: string;
  title?: string;
  language?: string;
  /** the host stores its transcript (privacy notice shown to the guest) */
  historyEnabled: boolean;
};

export type HostToGuest =
  | { t: 'host'; v: number; hostId: string }
  | { t: 'pending' }
  | { t: 'approved'; participantId: string; sharing: SharingMode; info: HostInfo }
  | { t: 'denied' }
  /** whether the host could open an engine session for this guest's microphone */
  | { t: 'mic'; accepted: boolean; reason?: 'trackInput' | 'maxSessions' | 'engine' }
  | { t: 'kicked' }
  | { t: 'ops'; ops: TranscriptOp[] }
  /** sharing switched off: the guest clears its view */
  | { t: 'sharingDisabled' }
  | { t: 'sharing'; sharing: SharingMode }
  | { t: 'pong'; n: number }
  | { t: 'ended' };

export const NAME_MAX = 40;
/** `#rrggbb`, or `palette:N` (N-th colour of the host's speaker palette, like roster participants) */
const COLOR_RE = /^(#[0-9a-fA-F]{6}|palette:\d{1,2})$/;

export function sanitizeName(name: unknown, fallback = 'Guest'): string {
  if (typeof name !== 'string') return fallback;
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return clean ? [...clean].slice(0, NAME_MAX).join('') : fallback;
}

export function sanitizeColor(color: unknown, fallback = '#0072b2'): string {
  return typeof color === 'string' && COLOR_RE.test(color) ? color.toLowerCase() : fallback;
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Validates a message received by the host (untrusted guest input). */
export function parseGuestMessage(text: string): GuestToHost | undefined {
  if (text.length > 4096) return undefined;
  const m = parseJson(text);
  if (!m) return undefined;
  switch (m.t) {
    case 'probe':
      return { t: 'probe', v: Number(m.v) || 0 };
    case 'hello': {
      if (typeof m.guestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(m.guestId)) return undefined;
      return {
        t: 'hello',
        v: Number(m.v) || 0,
        guestId: m.guestId,
        name: sanitizeName(m.name),
        color: sanitizeColor(m.color),
        listenerOnly: m.listenerOnly === true,
        muted: m.muted === true,
      };
    }
    case 'mute':
      return { t: 'mute', muted: m.muted === true };
    case 'ping':
      return { t: 'ping', n: Number(m.n) || 0 };
    case 'bye':
      return { t: 'bye' };
    default:
      return undefined;
  }
}

/** Validates a message received by the guest (the host is trusted with transcript content, not with shape). */
export function parseHostMessage(text: string): HostToGuest | undefined {
  const m = parseJson(text);
  if (!m || typeof m.t !== 'string') return undefined;
  switch (m.t) {
    case 'host':
      return typeof m.hostId === 'string' ? { t: 'host', v: Number(m.v) || 0, hostId: m.hostId } : undefined;
    case 'pending':
    case 'denied':
    case 'kicked':
    case 'sharingDisabled':
    case 'ended':
      return { t: m.t };
    case 'approved': {
      const info = m.info as Record<string, unknown> | undefined;
      if (typeof m.participantId !== 'string' || !SHARING_MODES.includes(m.sharing as SharingMode) || !info) return undefined;
      return {
        t: 'approved',
        participantId: m.participantId,
        sharing: m.sharing as SharingMode,
        info: {
          hostId: String(info.hostId ?? ''),
          ...(typeof info.title === 'string' ? { title: info.title } : {}),
          ...(typeof info.language === 'string' ? { language: info.language } : {}),
          historyEnabled: info.historyEnabled === true,
        },
      };
    }
    case 'mic':
      return {
        t: 'mic',
        accepted: m.accepted === true,
        ...(m.reason === 'trackInput' || m.reason === 'maxSessions' || m.reason === 'engine' ? { reason: m.reason } : {}),
      };
    case 'sharing':
      return SHARING_MODES.includes(m.sharing as SharingMode) ? { t: 'sharing', sharing: m.sharing as SharingMode } : undefined;
    case 'ops':
      return Array.isArray(m.ops) ? { t: 'ops', ops: m.ops as TranscriptOp[] } : undefined;
    case 'pong':
      return { t: 'pong', n: Number(m.n) || 0 };
    default:
      return undefined;
  }
}

export const encode = (m: GuestToHost | HostToGuest): string => JSON.stringify(m);

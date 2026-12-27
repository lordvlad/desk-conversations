/** Join links (`<app>#join=<room>&k=<secret>[&r=<relay>][&t=<turn>]`, DESIGN §5.7) and ICE server settings. */

export type TurnServer = { urls: string | string[]; username?: string; credential?: string };

export type JoinParams = {
  roomId: string;
  secret: string;
  /** relay base URL of the host (so a guest without any settings can use the relay fallback) */
  relay?: string;
  /** TURN servers the host configured; guests need them too, so they ride in the fragment (never sent to a server) */
  turn?: TurnServer[];
  /** `false` (`p=0`): the host disabled public signaling strategies, so guests only use the relay */
  publicSignaling?: boolean;
};

export const DEFAULT_STUN: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Sanitises user-entered TURN rows (`rtc.turn` setting). */
export function normalizeTurn(raw: unknown): TurnServer[] {
  if (!Array.isArray(raw)) return [];
  const out: TurnServer[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const urls = (Array.isArray(r.urls) ? r.urls : typeof r.urls === 'string' ? r.urls.split(/[\s,]+/) : [])
      .filter((u): u is string => typeof u === 'string')
      .map((u) => u.trim())
      .filter((u) => /^(turns?|stuns?):/i.test(u));
    if (urls.length === 0) continue;
    out.push({
      urls: urls.length === 1 ? urls[0]! : urls,
      ...(typeof r.username === 'string' && r.username ? { username: r.username } : {}),
      ...(typeof r.credential === 'string' && r.credential ? { credential: r.credential } : {}),
    });
  }
  return out;
}

export function iceServers(turn: readonly TurnServer[] | undefined): RTCIceServer[] {
  return [...DEFAULT_STUN, ...(turn ?? []).map((t) => ({ ...t, urls: Array.isArray(t.urls) ? [...t.urls] : t.urls }))];
}

export function buildJoinUrl(appBase: string, p: JoinParams): string {
  const q = new URLSearchParams();
  q.set('join', p.roomId);
  q.set('k', p.secret);
  if (p.relay) q.set('r', p.relay);
  if (p.publicSignaling === false) q.set('p', '0');
  const turn = normalizeTurn(p.turn);
  if (turn.length) q.set('t', btoa(JSON.stringify(turn)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  const base = appBase.split('#')[0]!;
  return `${base}#${q.toString()}`;
}

/** Parses a location hash / query (`#join=…&k=…`). Returns undefined when it isn't a valid join link. */
export function parseJoinParams(query: URLSearchParams | string): JoinParams | undefined {
  const q = typeof query === 'string' ? new URLSearchParams(query.replace(/^#/, '')) : query;
  const roomId = q.get('join') ?? '';
  const secret = q.get('k') ?? '';
  if (!ID_RE.test(roomId) || !ID_RE.test(secret)) return undefined;
  const relay = q.get('r') ?? undefined;
  let turn: TurnServer[] | undefined;
  const t = q.get('t');
  if (t) {
    try {
      const pad = t.length % 4 === 0 ? '' : '='.repeat(4 - (t.length % 4));
      turn = normalizeTurn(JSON.parse(atob(t.replace(/-/g, '+').replace(/_/g, '/') + pad)));
    } catch {
      turn = undefined;
    }
  }
  const publicSignaling = q.get('p') === '0' ? false : undefined;
  return { roomId, secret, ...(publicSignaling === false ? { publicSignaling } : {}), ...(relay && /^https?:\/\/|^wss?:\/\//i.test(relay) ? { relay } : {}), ...(turn?.length ? { turn } : {}) };
}

/** `https://relay` → `wss://relay/room/<id>` (the P6 room contract). */
export function relayRoomUrl(relayBase: string, roomId: string): string {
  const u = new URL(relayBase);
  u.protocol = u.protocol === 'https:' || u.protocol === 'wss:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/room/${encodeURIComponent(roomId)}`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

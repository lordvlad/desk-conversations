/**
 * Client side of the optional `deskconv-relay` backend (DESIGN §3, relay/README.md): the relay URL lives in the
 * settings (`relay.url`, Advanced → Relay), engines read it through {@link getRelayUrl}.
 */

let provider: () => string | undefined = () => undefined;

/** The web app wires this to `settingsStore.getExtra('relay.url')`; tests install their own. */
export function setRelayUrlProvider(fn: () => string | undefined): void {
  provider = fn;
}

/** Normalised base URL of the configured relay (`https://relay.example.com`, no trailing slash), or `undefined`. */
export function getRelayUrl(): string | undefined {
  return normalizeRelayUrl(provider() ?? '');
}

/**
 * Accepts `https://…`, `http://…`, `wss://…`, `ws://…` (and bare hosts, treated as https) and returns the HTTP(S) base
 * without trailing slashes, query or hash. `undefined` for empty/unparsable input or other schemes.
 */
export function normalizeRelayUrl(input: string): string | undefined {
  const raw = input.trim();
  if (raw === '') return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  const scheme = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  if (scheme !== 'https:' && scheme !== 'http:') return undefined;
  if (url.hostname === '') return undefined;
  const path = url.pathname.replace(/\/+$/, '');
  return `${scheme}//${url.host}${path}`;
}

/** `https://relay/x` + `/room/abc` → `wss://relay/x/room/abc`. */
export function relayWsUrl(base: string, path: string): string {
  return `${base.replace(/^http/i, 'ws')}${path.startsWith('/') ? path : `/${path}`}`;
}

export type RelayHealth = {
  ok: boolean;
  name: string;
  target: 'bun' | 'workers' | string;
  version?: string;
  features: { tokens: string[]; rooms: boolean; googleProxy: boolean };
};

export type RelayCheckResult =
  | { ok: true; health: RelayHealth; latencyMs: number; roomsReachable: boolean }
  | { ok: false; code: 'invalid-url' | 'unreachable' | 'not-relay' | 'http-error'; status?: number };

export type RelayCheckDeps = {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  now?: () => number;
  /** how long to wait for each step, default 6000 ms */
  timeoutMs?: number;
};

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      onTimeout();
      reject(new Error('timeout'));
    }, ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

function isHealth(v: unknown): v is RelayHealth {
  if (typeof v !== 'object' || v === null) return false;
  const h = v as Partial<RelayHealth>;
  return h.ok === true && h.name === 'deskconv-relay' && typeof h.features === 'object' && h.features !== null;
}

/**
 * Connectivity test for Settings → Advanced → Relay: `GET /health` (the browser's CORS check against the relay's
 * origin allowlist happens here, so "unreachable" can also mean "this app's origin is not allowed") and a probe
 * WebSocket on a throw-away room id to prove that WebSocket upgrades work through the host/proxy in between.
 */
export async function checkRelay(rawUrl: string, deps: RelayCheckDeps = {}): Promise<RelayCheckResult> {
  const base = normalizeRelayUrl(rawUrl);
  if (!base) return { ok: false, code: 'invalid-url' };
  const doFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const now = deps.now ?? (() => performance.now());
  const timeout = deps.timeoutMs ?? 6000;
  const started = now();
  const ctl = new AbortController();
  let res: Response;
  try {
    res = await withTimeout(doFetch(`${base}/health`, { signal: ctl.signal, cache: 'no-store' }), timeout, () => ctl.abort());
  } catch {
    return { ok: false, code: 'unreachable' };
  }
  const latencyMs = Math.round(now() - started);
  if (!res.ok) return { ok: false, code: 'http-error', status: res.status };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, code: 'not-relay' };
  }
  if (!isHealth(body)) return { ok: false, code: 'not-relay' };

  let roomsReachable = false;
  if (body.features.rooms) {
    const WS = deps.WebSocket ?? globalThis.WebSocket;
    if (WS) {
      const id = `probe-${Math.random().toString(36).slice(2, 12)}`;
      roomsReachable = await new Promise<boolean>((resolve) => {
        let ws: WebSocket;
        try {
          ws = new WS(relayWsUrl(base, `/room/${id}`));
        } catch {
          resolve(false);
          return;
        }
        const t = setTimeout(() => finish(false), timeout);
        const finish = (ok: boolean): void => {
          clearTimeout(t);
          try {
            ws.close(1000);
          } catch {
            /* already closed */
          }
          resolve(ok);
        };
        ws.onopen = () => finish(true);
        ws.onerror = () => finish(false);
      });
    }
  }
  return { ok: true, health: body, latencyMs, roomsReachable };
}

/**
 * Token minting for the cloud engines that cannot use the user's API key on a browser WebSocket (DESIGN §3).
 *
 * Order: **direct first** (`platform.http.fetch` → no CORS in the native app; in the browser only when the provider
 * allows the app's origin), **then the relay** (`POST {relay.url}/token/:provider`). The first browser failure that
 * looks like a CORS/network block is remembered per provider for a while so the next reconnect goes straight to the
 * relay instead of paying for a failing preflight every time.
 */
import { SttError } from '../errors';
import { getRelayUrl } from './relay';

export type HttpFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type MintParams = Record<string, unknown>;

export type MintResult = {
  token: string;
  /** epoch ms */
  expiresAt: number;
  /** provider connection URL when the provider hands one out (Gladia) or the relay knows the region's endpoint */
  url?: string;
};

export type MintOutcome = MintResult & { via: 'direct' | 'relay' };

/** A provider HTTP response that was readable but not successful (never a CORS/network failure). */
export class MintHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: 'invalid-key' | 'rate-limited' | 'rejected' | 'unavailable',
  ) {
    super(message);
    this.name = 'MintHttpError';
  }
}

export function classifyStatus(status: number): MintHttpError['code'] {
  if (status === 401 || status === 403) return 'invalid-key';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'unavailable';
  return 'rejected';
}

export type DirectMinter = (req: { apiKey: string; params: MintParams; http: HttpFetch; signal?: AbortSignal }) => Promise<MintResult>;

/** Engines whose credential can be verified without opening an audio session (the engine card's *Test* button). */
export interface KeyTestable {
  /** Mints a token (direct, then relay) and reports how; rejects with an `SttError` explaining the failure. */
  testKey(apiKey: string, signal?: AbortSignal): Promise<MintOutcome>;
}

export type MintOptions = {
  /** relay route and message label, e.g. `assemblyai` */
  provider: string;
  /** human readable provider name for error messages */
  providerLabel: string;
  apiKey: string;
  params?: MintParams;
  direct: DirectMinter;
  /**
   * Whether the provider's *error* responses carry CORS headers. When `false`, a failed browser request (bad key
   * included) is indistinguishable from a CORS block, which changes the advice we give when no relay is set.
   */
  corsReadableErrors: boolean;
  http: HttpFetch;
  isNative: boolean;
  /** default {@link getRelayUrl} */
  relayUrl?: string | undefined;
  signal?: AbortSignal | undefined;
  now?: () => number;
};

const BLOCKED_FOR_MS = 10 * 60_000;
const blockedUntil = new Map<string, number>();

/** Forgets which providers were found to be blocked (tests; after the user changed the relay URL). */
export function resetMintMemory(): void {
  blockedUntil.clear();
}

function errorFor(e: MintHttpError, label: string, via: 'direct' | 'relay'): SttError {
  switch (e.code) {
    case 'invalid-key':
      return new SttError('invalid-key', `${label} rejected the API key`, { fatal: true, cause: e });
    case 'rate-limited':
      return new SttError('rate-limited', `${label} is rate limiting new sessions`, { cause: e });
    case 'rejected':
      return new SttError('mint-rejected', `${label} refused the session request (${via}, HTTP ${e.status}): ${e.message}`, { fatal: true, cause: e });
    case 'unavailable':
      return new SttError('mint-unavailable', `${label} is temporarily unavailable`, { cause: e });
  }
}

/** Calls the relay's token route; throws {@link MintHttpError} for readable failures, `TypeError` when unreachable. */
export async function mintViaRelay(
  relayUrl: string,
  provider: string,
  apiKey: string,
  params: MintParams,
  http: HttpFetch,
  signal?: AbortSignal,
): Promise<MintResult> {
  const res = await http(`${relayUrl}/token/${encodeURIComponent(provider)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, apiKey }),
    ...(signal ? { signal } : {}),
  });
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
    const code = err?.code;
    const mapped: MintHttpError['code'] =
      code === 'invalid-key' ? 'invalid-key' : code === 'rate-limited' ? 'rate-limited' : code === 'upstream-unavailable' ? 'unavailable' : classifyStatus(res.status);
    throw new MintHttpError(res.status, err?.message ?? `relay answered HTTP ${res.status}`, mapped);
  }
  const ok = body as { token?: unknown; expiresAt?: unknown; url?: unknown } | undefined;
  if (!ok || typeof ok.token !== 'string' || typeof ok.expiresAt !== 'number') {
    throw new MintHttpError(502, 'the relay answered with an unexpected body — is this a deskconv-relay?', 'unavailable');
  }
  return { token: ok.token, expiresAt: ok.expiresAt, ...(typeof ok.url === 'string' ? { url: ok.url } : {}) };
}

export async function mintToken(o: MintOptions): Promise<MintOutcome> {
  const now = o.now ?? Date.now;
  const params = o.params ?? {};
  const relayUrl = o.isNative ? undefined : (o.relayUrl ?? getRelayUrl());
  const skipDirect = !o.isNative && relayUrl !== undefined && (blockedUntil.get(o.provider) ?? 0) > now();

  if (!skipDirect) {
    try {
      return { ...(await o.direct({ apiKey: o.apiKey, params, http: o.http, ...(o.signal ? { signal: o.signal } : {}) })), via: 'direct' };
    } catch (e) {
      if (o.signal?.aborted) throw e;
      if (e instanceof MintHttpError) {
        // a readable HTTP error means CORS is fine; a bad key will not get better through the relay
        throw errorFor(e, o.providerLabel, 'direct');
      }
      if (o.isNative) throw new SttError('network', `Could not reach ${o.providerLabel}`, { cause: e });
      // browser: TypeError = offline, DNS, or a CORS block
      if (relayUrl === undefined) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw new SttError('network', `Offline: could not reach ${o.providerLabel}`, { cause: e });
        }
        if (o.corsReadableErrors) throw new SttError('network', `Could not reach ${o.providerLabel}`, { cause: e });
        throw new SttError(
          'relay-required',
          `${o.providerLabel} did not accept the request from the browser. Check the API key; if it is right, this provider needs the relay (Settings → Advanced → Relay).`,
          { fatal: true, cause: e },
        );
      }
      blockedUntil.set(o.provider, now() + BLOCKED_FOR_MS);
    }
  }

  // relayUrl is defined here (either skipDirect, or direct failed with a browser-level error)
  try {
    return { ...(await mintViaRelay(relayUrl!, o.provider, o.apiKey, params, o.http, o.signal)), via: 'relay' };
  } catch (e) {
    if (o.signal?.aborted) throw e;
    if (e instanceof MintHttpError) throw errorFor(e, o.providerLabel, 'relay');
    throw new SttError('relay-unreachable', `Could not reach the relay at ${relayUrl}`, { cause: e });
  }
}

import { type MintContext, TokenError } from './types.ts';

/** Maps an upstream HTTP status onto the relay's error contract. */
export function upstreamError(status: number, reportedStatus: number = status): TokenError {
  if (status === 401 || status === 403) {
    return new TokenError(401, 'invalid-key', 'The provider rejected the API key', reportedStatus);
  }
  if (status === 429) {
    return new TokenError(429, 'rate-limited', 'The provider rate-limited the request', status);
  }
  if (status >= 400 && status < 500) {
    return new TokenError(400, 'upstream-rejected', 'The provider rejected the request', status);
  }
  return new TokenError(502, 'upstream-unavailable', 'The provider is unavailable', status);
}

/**
 * POSTs JSON to a provider and returns the parsed JSON object.
 * Never forwards upstream bodies or fetch error texts (they could echo request data),
 * never follows redirects (a redirect would carry the key to another host).
 */
export async function postJson(
  ctx: Pick<MintContext, 'fetch' | 'timeoutMs'>,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  /** Providers that signal a bad key with a non-401 status inspect the error body here (never forwarded). */
  isInvalidKey?: (status: number, errorBody: unknown) => boolean,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch {
    throw new TokenError(502, 'upstream-unavailable', 'The provider could not be reached');
  }
  if (!response.ok) {
    if (isInvalidKey) {
      const errorBody: unknown = await response.json().catch(() => undefined);
      if (isInvalidKey(response.status, errorBody)) throw upstreamError(401, response.status);
    }
    throw upstreamError(response.status);
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw unexpectedResponse();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw unexpectedResponse();
  return parsed as Record<string, unknown>;
}

export function unexpectedResponse(): TokenError {
  return new TokenError(502, 'upstream-unavailable', 'The provider returned an unexpected response');
}

/** Required non-empty string field of an upstream response. */
export function requireString(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value.length === 0) throw unexpectedResponse();
  return value;
}

/** Optional finite number field of an upstream response. */
export function optionalNumber(source: Record<string, unknown>, field: string): number | undefined {
  const value = source[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Optional integer request parameter within [min, max]. */
export function intParam(
  params: Record<string, unknown>,
  name: string,
  min: number,
  max: number,
): number | undefined {
  const value = params[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new TokenError(400, 'invalid-params', `${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Optional enum request parameter. */
export function enumParam<T extends string>(
  params: Record<string, unknown>,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const value = params[name];
  if (value === undefined) return undefined;
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new TokenError(400, 'invalid-params', `${name} must be one of: ${allowed.join(', ')}`);
  }
  return match;
}

/** Optional plain-object request parameter. */
export function objectParam(params: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
  const value = params[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TokenError(400, 'invalid-params', `${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

import { CapacitorHttp, type HttpOptions, type HttpResponse } from '@capacitor/core';
import { base64ToBytes, bytesToBase64 } from './pcm';

/**
 * `fetch` on top of `CapacitorHttp.request` (native `HttpURLConnection`, no CORS). Wire facts this adapter
 * compensates for (verified against Capacitor Android 9.2 `HttpRequestHandler` / `CapacitorHttpUrlConnection`):
 *
 *  - request bodies are only written when a `Content-Type` header is present → one is added when missing;
 *    binary bodies travel as base64 with `dataType: 'file'`;
 *  - responses with a JSON `Content-Type` come back **parsed** (`data` is an object/number/…), every other
 *    successful response honours `responseType` (`arraybuffer` → base64) and error responses (`error: true`) of
 *    non-JSON type come back as a decoded **string**;
 *  - response header values of repeated headers are joined with ", ".
 */

export type NativeHttpRequester = (options: HttpOptions) => Promise<HttpResponse>;

export type NativeFetchDeps = {
  /** default `CapacitorHttp.request` */
  request?: NativeHttpRequester;
  /** native connect/read timeouts in ms (defaults 30 s / 60 s); `AbortSignal.timeout()` on the request works too */
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
};

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

type PreparedBody = { data: unknown; dataType?: 'file'; contentType?: string };

async function prepareBody(body: BodyInit | null | undefined): Promise<PreparedBody | undefined> {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return { data: body, contentType: 'text/plain;charset=UTF-8' };
  if (body instanceof URLSearchParams) {
    return { data: body.toString(), contentType: 'application/x-www-form-urlencoded;charset=UTF-8' };
  }
  if (body instanceof ArrayBuffer) {
    return { data: bytesToBase64(new Uint8Array(body)), dataType: 'file', contentType: 'application/octet-stream' };
  }
  if (ArrayBuffer.isView(body)) {
    const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return { data: bytesToBase64(bytes), dataType: 'file', contentType: 'application/octet-stream' };
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return { data: bytesToBase64(new Uint8Array(await body.arrayBuffer())), dataType: 'file', contentType: body.type || 'application/octet-stream' };
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    // serialise through Response so the multipart boundary and file parts are produced by the platform
    const r = new Response(body);
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { data: bytesToBase64(bytes), dataType: 'file', contentType: r.headers.get('content-type') ?? 'application/octet-stream' };
  }
  throw new TypeError('Unsupported request body type for the native HTTP client (streams are not supported)');
}

function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function lookupHeader(headers: Record<string, unknown>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower && typeof v === 'string') return v;
  return undefined;
}

const textEncoder = new TextEncoder();

/** Body bytes of a `CapacitorHttp` result (see the notes at the top of this file). */
export function nativeResponseBytes(res: HttpResponse): Uint8Array {
  const headers = (res.headers ?? {}) as Record<string, unknown>;
  const contentType = lookupHeader(headers, 'content-type') ?? '';
  const data: unknown = res.data;
  if (data === undefined || data === '') return new Uint8Array(0);
  const isError = ('error' in res && res.error === true) || res.status >= 400;
  // mirrors HttpRequestHandler.readData: errors parse application/json and application/vnd.api+json, successes only application/json
  const parsedByNative = isError
    ? contentType.includes('application/json') || contentType.includes('application/vnd.api+json')
    : contentType.includes('application/json');
  if (parsedByNative) {
    if (typeof data === 'string') {
      // a quoted JSON string is returned *unquoted* by the native layer; raw text that failed to parse arrives as is
      try {
        JSON.parse(data);
        return textEncoder.encode(data);
      } catch {
        return textEncoder.encode(JSON.stringify(data));
      }
    }
    return textEncoder.encode(JSON.stringify(data));
  }
  if (typeof data === 'string') return isError ? textEncoder.encode(data) : base64ToBytes(data);
  // non-string payload with a non-JSON content type (defensive: e.g. web implementation of the plugin)
  return textEncoder.encode(JSON.stringify(data));
}

export function responseFromNative(res: HttpResponse, requestUrl: string, method: string): Response {
  if (!Number.isInteger(res.status) || res.status < 200 || res.status > 599) {
    if (!NULL_BODY_STATUS.has(res.status)) throw new TypeError(`Network request failed (status ${res.status})`);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries((res.headers ?? {}) as Record<string, unknown>)) {
    // HttpURLConnection reports the status line under a null key
    if (!k || k === 'null' || typeof v !== 'string') continue;
    try {
      headers.append(k, v);
    } catch {
      // invalid header name/value: skip
    }
  }
  const nullBody = NULL_BODY_STATUS.has(res.status) || method === 'HEAD';
  const bytes = nullBody ? null : nativeResponseBytes(res);
  // the platform has already decoded gzip/deflate; the body is plain bytes
  headers.delete('content-encoding');
  if (bytes) headers.set('content-length', String(bytes.byteLength));
  const response = new Response(bytes as BodyInit | null, { status: res.status, headers });
  const finalUrl = typeof res.url === 'string' && res.url ? res.url : requestUrl;
  Object.defineProperty(response, 'url', { value: finalUrl, configurable: true });
  Object.defineProperty(response, 'redirected', { value: finalUrl !== requestUrl, configurable: true });
  return response;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

export function createNativeFetch(deps: NativeFetchDeps = {}): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const request = deps.request ?? ((o: HttpOptions) => CapacitorHttp.request(o));
  const connectTimeout = deps.connectTimeoutMs ?? 30_000;
  const readTimeout = deps.readTimeoutMs ?? 60_000;

  return async (input, init) => {
    const asRequest = typeof Request !== 'undefined' && (input as unknown) instanceof Request ? (input as unknown as Request) : undefined;
    const url = asRequest ? asRequest.url : String(input);
    const method = (init?.method ?? asRequest?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? asRequest?.signal ?? undefined;
    if (signal?.aborted) throw abortError(signal);

    const headers = new Headers(init?.headers ?? asRequest?.headers);
    let rawBody: BodyInit | null | undefined = init?.body;
    if (rawBody === undefined && asRequest && asRequest.body) rawBody = await asRequest.clone().arrayBuffer();
    if (method === 'GET' || method === 'HEAD') {
      if (rawBody !== null && rawBody !== undefined) throw new TypeError(`Request with ${method} method cannot have body.`);
    }
    const body = await prepareBody(rawBody);
    if (body && !headers.has('content-type')) headers.set('content-type', body.contentType ?? 'text/plain;charset=UTF-8');

    const redirect = init?.redirect ?? asRequest?.redirect ?? 'follow';
    const options: HttpOptions = {
      url,
      method,
      headers: headerRecord(headers),
      responseType: 'arraybuffer',
      connectTimeout,
      readTimeout,
      ...(redirect === 'follow' ? {} : { disableRedirects: true }),
      ...(body ? { data: body.data, ...(body.dataType ? { dataType: body.dataType } : {}) } : {}),
    };

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return;
      // the signal may have fired while the body was being prepared: no event will come for that
      if (signal.aborted) return reject(abortError(signal));
      onAbort = () => reject(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    let result: HttpResponse;
    try {
      // the native call cannot be cancelled; on abort its eventual result is discarded
      const pending = request(options);
      pending.catch(() => undefined);
      result = signal ? await Promise.race([pending, aborted]) : await pending;
    } catch (e) {
      if (signal?.aborted) throw abortError(signal);
      throw e instanceof TypeError ? e : new TypeError(e instanceof Error ? e.message || 'Network request failed' : 'Network request failed', { cause: e });
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (redirect === 'error' && result.status >= 300 && result.status < 400) {
      throw new TypeError('Failed to fetch: unexpected redirect');
    }
    return responseFromNative(result, url, method);
  };
}

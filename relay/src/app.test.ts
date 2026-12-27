import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { MiddlewareHandler } from 'hono';
import { createApp, MAX_TOKEN_BODY_BYTES, type RelayDeps } from './app.ts';
import { DEFAULT_ALLOWED_ORIGIN, loadConfig, type RelayConfig } from './config.ts';

const API_KEY = 'sk-test-SECRET-key-0123456789';
const PAGES = 'https://lordvlad.github.io';

type UpstreamCall = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** Mock upstream: records the request and answers with `reply`. */
function mockUpstream(reply: (call: UpstreamCall) => Response | Promise<Response>) {
  const calls: UpstreamCall[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    const call: UpstreamCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    };
    calls.push(call);
    return reply(call);
  };
  return { calls, fetch: impl as typeof fetch };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const roomsHandler: MiddlewareHandler = async (c) => c.text('rooms-handler');
const googleHandler: MiddlewareHandler = async (c) => c.text('google-handler');

function makeApp(overrides: Partial<RelayDeps> = {}, config: Partial<RelayConfig> = {}) {
  return createApp({
    config: { ...loadConfig({}), ...config },
    target: 'bun',
    rooms: roomsHandler,
    ...overrides,
  });
}

function postToken(app: ReturnType<typeof makeApp>, provider: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`/token/${provider}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

let consoleSpies: ReturnType<typeof spyOn>[] = [];
beforeEach(() => {
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    spyOn(console, method).mockImplementation(() => {}),
  );
});
afterEach(() => {
  for (const spy of consoleSpies) spy.mockRestore();
});

function consoleOutput(): string {
  return JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
}

describe('GET /health', () => {
  test('reports target, version and features', async () => {
    const res = await makeApp().request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      name: 'deskconv-relay',
      target: 'bun',
      version: expect.any(String),
      features: {
        tokens: ['assemblyai', 'speechmatics', 'gladia', 'deepgram', 'openai'],
        rooms: true,
        googleProxy: false,
      },
    });
  });

  test('googleProxy feature follows the dependency and target is passed through', async () => {
    const res = await makeApp({ googleProxy: googleHandler, target: 'workers' }).request('/health');
    const body = (await res.json()) as { target: string; features: { googleProxy: boolean } };
    expect(body.target).toBe('workers');
    expect(body.features.googleProxy).toBe(true);
  });
});

describe('POST /token/:provider — upstream requests and success shapes', () => {
  beforeEach(() => {
    spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  });
  afterEach(() => {
    spyOn(Date, 'now').mockRestore();
  });

  test('assemblyai (default region)', async () => {
    const upstream = mockUpstream(() => json({ token: 'aai-tok', expires_in_seconds: 60 }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'assemblyai', { apiKey: API_KEY });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      token: 'aai-tok',
      expiresAt: 1_700_000_060_000,
      url: 'wss://streaming.assemblyai.com/v3/ws',
    });
    expect(upstream.calls).toHaveLength(1);
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://token.assemblyai.com/v1/token');
    expect(call.method).toBe('POST');
    expect(call.headers.authorization).toBe(API_KEY);
    expect(call.body).toEqual({ product: 'streaming', expires_in_seconds: 60 });
  });

  test('assemblyai with region and session cap', async () => {
    const upstream = mockUpstream(() => json({ token: 't', expires_in_seconds: 120 }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'assemblyai', {
      apiKey: API_KEY,
      region: 'eu',
      expiresInSeconds: 120,
      maxSessionDurationSeconds: 1800,
    });
    expect(await res.json()).toEqual({
      token: 't',
      expiresAt: 1_700_000_120_000,
      url: 'wss://streaming.eu.assemblyai.com/v3/ws',
    });
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://token.eu.assemblyai.com/v1/token');
    expect(call.body).toEqual({ product: 'streaming', expires_in_seconds: 120, max_session_duration_seconds: 1800 });
  });

  test('assemblyai rejects out-of-range params without calling upstream', async () => {
    const upstream = mockUpstream(() => json({}));
    const app = makeApp({ fetch: upstream.fetch });
    for (const params of [{ expiresInSeconds: 601 }, { expiresInSeconds: 0 }, { maxSessionDurationSeconds: 59 }, { region: 'moon' }, { expiresInSeconds: '60' }]) {
      const res = await postToken(app, 'assemblyai', { apiKey: API_KEY, ...params });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid-params');
    }
    expect(upstream.calls).toHaveLength(0);
  });

  test('speechmatics', async () => {
    const upstream = mockUpstream(() => json({ key_value: 'sm-jwt' }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'speechmatics', { apiKey: API_KEY });
    expect(await res.json()).toEqual({
      token: 'sm-jwt',
      expiresAt: 1_700_000_060_000,
      url: 'wss://global.rt.speechmatics.com/v2',
    });
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://mp.speechmatics.com/v1/jwts?type=rt');
    expect(call.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(call.body).toEqual({ ttl: 60 });
  });

  test('speechmatics ttl and region', async () => {
    const upstream = mockUpstream(() => json({ key_value: 'sm-jwt' }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'speechmatics', {
      apiKey: API_KEY,
      ttl: 600,
      region: 'eu',
    });
    expect(await res.json()).toEqual({
      token: 'sm-jwt',
      expiresAt: 1_700_000_600_000,
      url: 'wss://eu.rt.speechmatics.com/v2',
    });
    expect(upstream.calls[0]!.body).toEqual({ ttl: 600 });
    const bad = await postToken(makeApp({ fetch: upstream.fetch }), 'speechmatics', { apiKey: API_KEY, ttl: 59 });
    expect(bad.status).toBe(400);
  });

  test('gladia passes the init config through untouched', async () => {
    const config = { encoding: 'wav/pcm', sample_rate: 16000, bit_depth: 16, channels: 1, language_config: { languages: ['de'] } };
    const upstream = mockUpstream(() => json({ id: 'sess-1', url: 'wss://api.gladia.io/v2/live?token=sess-1' }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'gladia', { apiKey: API_KEY, config });
    expect(await res.json()).toEqual({
      token: 'sess-1',
      expiresAt: 1_700_000_060_000,
      url: 'wss://api.gladia.io/v2/live?token=sess-1',
    });
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://api.gladia.io/v2/live');
    expect(call.headers['x-gladia-key']).toBe(API_KEY);
    expect(call.headers.authorization).toBeUndefined();
    expect(call.body).toEqual(config);
  });

  test('gladia rejects a non-object config', async () => {
    const res = await postToken(makeApp({ fetch: mockUpstream(() => json({})).fetch }), 'gladia', {
      apiKey: API_KEY,
      config: 'nope',
    });
    expect(res.status).toBe(400);
  });

  test('deepgram', async () => {
    const upstream = mockUpstream(() => json({ access_token: 'dg-jwt', expires_in: 30 }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', { apiKey: API_KEY, ttlSeconds: 30 });
    expect(await res.json()).toEqual({
      token: 'dg-jwt',
      expiresAt: 1_700_000_030_000,
      url: 'wss://api.deepgram.com/v1/listen',
    });
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://api.deepgram.com/v1/auth/grant');
    expect(call.headers.authorization).toBe(`Token ${API_KEY}`);
    expect(call.body).toEqual({ ttl_seconds: 30 });
  });

  test('openai transcription client secret', async () => {
    const upstream = mockUpstream(() => json({ value: 'ek_abc', expires_at: 1_700_000_090, session: {} }));
    const session = { audio: { input: { transcription: { model: 'gpt-4o-transcribe' } } } };
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'openai', { apiKey: API_KEY, session });
    expect(await res.json()).toEqual({ token: 'ek_abc', expiresAt: 1_700_000_090_000 });
    const call = upstream.calls[0]!;
    expect(call.url).toBe('https://api.openai.com/v1/realtime/client_secrets');
    expect(call.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(call.body).toEqual({
      expires_after: { anchor: 'created_at', seconds: 60 },
      session: { type: 'transcription', ...session },
    });
  });

  test('openai refuses non-transcription sessions', async () => {
    const res = await postToken(makeApp({ fetch: mockUpstream(() => json({})).fetch }), 'openai', {
      apiKey: API_KEY,
      session: { type: 'realtime' },
    });
    expect(res.status).toBe(400);
  });

  test('upstream base URLs come from the config', async () => {
    const upstream = mockUpstream(() => json({ access_token: 't', expires_in: 1 }));
    const config = loadConfig({});
    const app = makeApp({ fetch: upstream.fetch }, { upstream: { ...config.upstream, deepgram: 'http://127.0.0.1:9' } });
    await postToken(app, 'deepgram', { apiKey: API_KEY });
    expect(upstream.calls[0]!.url).toBe('http://127.0.0.1:9/v1/auth/grant');
  });

  test('upstream requests never follow redirects', async () => {
    let init: RequestInit | undefined;
    const fetchSpy = (async (_url: string | URL | Request, i?: RequestInit) => {
      init = i;
      return json({ access_token: 't', expires_in: 1 });
    }) as typeof fetch;
    await postToken(makeApp({ fetch: fetchSpy }), 'deepgram', { apiKey: API_KEY });
    expect(init?.redirect).toBe('manual');
  });
});

describe('POST /token/:provider — upstream error mapping', () => {
  const cases: [number, number, string][] = [
    [401, 401, 'invalid-key'],
    [403, 401, 'invalid-key'],
    [429, 429, 'rate-limited'],
    [400, 400, 'upstream-rejected'],
    [404, 400, 'upstream-rejected'],
    [422, 400, 'upstream-rejected'],
    [500, 502, 'upstream-unavailable'],
    [503, 502, 'upstream-unavailable'],
  ];
  for (const [upstreamStatus, status, code] of cases) {
    test(`upstream ${upstreamStatus} -> ${status} ${code}`, async () => {
      // The upstream error body deliberately echoes the key: it must never be forwarded.
      const upstream = mockUpstream(() => json({ error: `bad key ${API_KEY}` }, upstreamStatus));
      const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', { apiKey: API_KEY });
      expect(res.status).toBe(status);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: { code, message: expect.any(String), upstreamStatus } });
      expect(text).not.toContain(API_KEY);
      expect(consoleOutput()).not.toContain(API_KEY);
    });
  }

  test('deepgram signals a bad key with 400 "Invalid credentials." -> 401 invalid-key', async () => {
    const upstream = mockUpstream(() => json({ err_code: 'BAD_REQUEST', err_msg: 'Invalid credentials.' }, 400));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', { apiKey: API_KEY });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'invalid-key', message: expect.any(String), upstreamStatus: 400 } });
  });

  test('assemblyai signals a bad key with 404 "Invalid API key" -> 401 invalid-key', async () => {
    const upstream = mockUpstream(() => json({ detail: 'Invalid API key' }, 404));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'assemblyai', { apiKey: API_KEY });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'invalid-key', message: expect.any(String), upstreamStatus: 404 } });
    const other = mockUpstream(() => json({ detail: 'Not found' }, 404));
    expect((await postToken(makeApp({ fetch: other.fetch }), 'assemblyai', { apiKey: API_KEY })).status).toBe(400);
  });

  test('network error -> 502 upstream-unavailable without upstreamStatus', async () => {
    const failing = (async () => {
      throw new TypeError(`connect ECONNREFUSED while sending ${API_KEY}`);
    }) as unknown as typeof fetch;
    const res = await postToken(makeApp({ fetch: failing }), 'assemblyai', { apiKey: API_KEY });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'upstream-unavailable', message: expect.any(String) } });
    expect(text).not.toContain(API_KEY);
    expect(consoleOutput()).not.toContain(API_KEY);
  });

  test('upstream timeout -> 502', async () => {
    const hanging = ((_url: string | URL | Request, init?: RequestInit) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'TimeoutError')));
      return promise;
    }) as typeof fetch;
    const res = await postToken(makeApp({ fetch: hanging }, { upstreamTimeoutMs: 30 }), 'gladia', { apiKey: API_KEY });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('upstream-unavailable');
  });

  test('redirects and malformed upstream bodies -> 502', async () => {
    for (const reply of [
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      () => new Response('<html>', { status: 200 }),
      () => json({ unexpected: true }),
      () => json(['array']),
    ]) {
      const res = await postToken(makeApp({ fetch: mockUpstream(reply).fetch }), 'deepgram', { apiKey: API_KEY });
      expect(res.status).toBe(502);
    }
  });
});

describe('POST /token/:provider — request validation', () => {
  const noUpstream = () => mockUpstream(() => json({}));

  test('unknown provider -> 404 (including Object.prototype names)', async () => {
    const app = makeApp({ fetch: noUpstream().fetch });
    for (const name of ['nope', 'constructor', '__proto__', 'toString']) {
      const res = await postToken(app, name, { apiKey: API_KEY });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unknown-provider');
    }
  });

  test('invalid JSON -> 400', async () => {
    const upstream = noUpstream();
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', '{"apiKey": ');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid-json');
    expect(upstream.calls).toHaveLength(0);
  });

  test('non-object JSON -> 400', async () => {
    for (const body of ['[]', '"x"', 'null', '1']) {
      expect((await postToken(makeApp({ fetch: noUpstream().fetch }), 'deepgram', body)).status).toBe(400);
    }
  });

  test('missing / empty / non-string apiKey -> 400', async () => {
    const app = makeApp({ fetch: noUpstream().fetch });
    for (const body of [{}, { apiKey: '' }, { apiKey: 42 }, { ttlSeconds: 5 }]) {
      const res = await postToken(app, 'deepgram', body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('missing-api-key');
    }
  });

  test('apiKey that cannot be a header value -> 400 and is not echoed', async () => {
    const upstream = noUpstream();
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', { apiKey: 'abc\r\nX-Evil: 1' });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('X-Evil');
    expect(upstream.calls).toHaveLength(0);
  });

  test('body over 8 KB -> 413 (declared and streamed)', async () => {
    const upstream = noUpstream();
    const app = makeApp({ fetch: upstream.fetch });
    const big = JSON.stringify({ apiKey: API_KEY, pad: 'x'.repeat(MAX_TOKEN_BODY_BYTES) });
    const res = await postToken(app, 'deepgram', big);
    expect(res.status).toBe(413);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe('payload-too-large');
    expect(text).not.toContain(API_KEY);

    const streamed = await app.request('/token/deepgram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      // @ts-expect-error Bun/undici need duplex for stream bodies
      duplex: 'half',
    });
    expect(streamed.status).toBe(413);
    expect(upstream.calls).toHaveLength(0);
  });

  test('a body of exactly 8 KB is accepted', async () => {
    const base = JSON.stringify({ apiKey: API_KEY, pad: '' });
    const pad = 'x'.repeat(MAX_TOKEN_BODY_BYTES - base.length);
    const body = JSON.stringify({ apiKey: API_KEY, pad });
    expect(body.length).toBe(MAX_TOKEN_BODY_BYTES);
    const upstream = mockUpstream(() => json({ access_token: 't', expires_in: 1 }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', body);
    expect(res.status).toBe(200);
  });

  test('the key is never in a success response nor in console output', async () => {
    const upstream = mockUpstream(() => json({ access_token: 't', expires_in: 1 }));
    const res = await postToken(makeApp({ fetch: upstream.fetch }), 'deepgram', { apiKey: API_KEY });
    expect(await res.text()).not.toContain(API_KEY);
    expect(consoleOutput()).not.toContain(API_KEY);
    expect(consoleOutput()).toBe('[]');
  });

  test('an unexpected provider crash is a generic 500 that does not echo the message', async () => {
    const broken = (async () => ({
      get ok(): boolean {
        throw new Error(`internal ${API_KEY}`);
      },
    })) as unknown as typeof fetch;
    const res = await postToken(makeApp({ fetch: broken }), 'deepgram', { apiKey: API_KEY });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(API_KEY);
    expect(consoleOutput()).not.toContain(API_KEY);
  });
});

describe('CORS', () => {
  test('default config allows only the Pages origin', async () => {
    expect(loadConfig({}).allowedOrigins).toEqual([DEFAULT_ALLOWED_ORIGIN]);
    const app = makeApp();
    const ok = await app.request('/health', { headers: { Origin: PAGES } });
    expect(ok.headers.get('access-control-allow-origin')).toBe(PAGES);
    expect(ok.headers.get('vary')).toContain('Origin');

    const bad = await app.request('/health', { headers: { Origin: 'https://evil.example' } });
    expect(bad.status).toBe(200);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    expect(bad.headers.get('vary')).toContain('Origin');
  });

  test('preflight', async () => {
    const res = await makeApp().request('/token/deepgram', {
      method: 'OPTIONS',
      headers: {
        Origin: PAGES,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(PAGES);
    expect(res.headers.get('access-control-allow-methods')).toBe('GET,POST,OPTIONS');
    expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type');
  });

  test('preflight from a disallowed origin gets no ACAO', async () => {
    const res = await makeApp().request('/token/deepgram', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('ALLOWED_ORIGINS list is exact-match and normalises trailing slashes', async () => {
    const config = loadConfig({ ALLOWED_ORIGINS: 'https://a.example/, capacitor://localhost ,https://localhost' });
    expect(config.allowedOrigins).toEqual(['https://a.example', 'capacitor://localhost', 'https://localhost']);
    const app = makeApp({}, { allowedOrigins: config.allowedOrigins });
    for (const origin of config.allowedOrigins) {
      const res = await app.request('/health', { headers: { Origin: origin } });
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    }
    const res = await app.request('/health', { headers: { Origin: 'https://a.example.evil.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('* allows any origin', async () => {
    const app = makeApp({}, { allowedOrigins: loadConfig({ ALLOWED_ORIGINS: '*' }).allowedOrigins });
    const res = await app.request('/health', { headers: { Origin: 'https://anything.example' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});

describe('WebSocket routes (guards)', () => {
  const upgrade = { Upgrade: 'websocket' };

  test('disallowed browser Origin -> 403 on /room and /proxy/google', async () => {
    const app = makeApp({ googleProxy: googleHandler });
    for (const path of ['/room/abcdefgh', '/proxy/google']) {
      const res = await app.request(path, { headers: { ...upgrade, Origin: 'https://evil.example' } });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('origin-not-allowed');
    }
  });

  test('allowed or missing Origin reaches the handler', async () => {
    const app = makeApp({ googleProxy: googleHandler });
    for (const headers of [{ Origin: PAGES }, {}] as Record<string, string>[]) {
      expect(await (await app.request('/room/abcdefgh', { headers })).text()).toBe('rooms-handler');
      expect(await (await app.request('/proxy/google', { headers })).text()).toBe('google-handler');
    }
  });

  test('* config accepts any origin', async () => {
    const app = makeApp({}, { allowedOrigins: ['*'] });
    const res = await app.request('/room/abcdefgh', { headers: { Origin: 'https://x.example' } });
    expect(await res.text()).toBe('rooms-handler');
  });

  test('roomId must match ^[A-Za-z0-9_-]{8,128}$', async () => {
    const app = makeApp();
    const valid = ['abcdefgh', 'A_b-C_d-1234', 'x'.repeat(128)];
    const invalid = ['short', 'x'.repeat(129), 'has.dot.in.it', 'with%20space1', 'ünicode-room'];
    for (const id of valid) expect((await app.request(`/room/${id}`)).status).toBe(200);
    for (const id of invalid) {
      const res = await app.request(`/room/${id}`);
      expect(res.status).toBe(400);
    }
  });

  test('/proxy/google is 501 unsupported without a handler', async () => {
    const res = await makeApp().request('/proxy/google', { headers: upgrade });
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: { code: 'unsupported', message: expect.any(String) } });
  });

  test('a handler that does not upgrade falls through to 426', async () => {
    const passThrough: MiddlewareHandler = async (_c, next) => {
      await next();
    };
    const app = makeApp({ rooms: passThrough, googleProxy: passThrough });
    expect((await app.request('/room/abcdefgh')).status).toBe(426);
    expect((await app.request('/proxy/google')).status).toBe(426);
  });

  test('unknown paths are JSON 404', async () => {
    const res = await makeApp().request('/nope');
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not-found');
  });
});

describe('loadConfig', () => {
  test('defaults', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      allowedOrigins: [PAGES],
      port: 8787,
      maxRoomPeers: 16,
      roomIdleMs: 600_000,
      maxMessageBytes: 65_536,
      googleProxy: true,
      upstreamTimeoutMs: 10_000,
    });
  });

  test('overrides and GOOGLE_PROXY off switch', () => {
    const config = loadConfig({ PORT: '9000', MAX_ROOM_PEERS: '4', ROOM_IDLE_MS: '1000', MAX_MESSAGE_BYTES: '128', GOOGLE_PROXY: 'off' });
    expect(config).toMatchObject({ port: 9000, maxRoomPeers: 4, roomIdleMs: 1000, maxMessageBytes: 128, googleProxy: false });
    expect(loadConfig({ GOOGLE_PROXY: '1' }).googleProxy).toBe(true);
    expect(loadConfig({ GOOGLE_PROXY: 'false' }).googleProxy).toBe(false);
  });

  test('invalid numbers fail fast', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow('PORT');
    expect(() => loadConfig({ MAX_ROOM_PEERS: '0' })).toThrow('MAX_ROOM_PEERS');
  });

  test('a * entry wins over the rest of the list', () => {
    expect(loadConfig({ ALLOWED_ORIGINS: 'https://a.example,*' }).allowedOrigins).toEqual(['*']);
  });
});

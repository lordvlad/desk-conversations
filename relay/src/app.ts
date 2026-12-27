import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { isOriginAllowed, RELAY_NAME, RELAY_VERSION, type RelayConfig } from './config.ts';
import { ROOM_ID_PATTERN } from './rooms/policy.ts';
import { TOKEN_PROVIDERS, TokenError } from './tokens/index.ts';

export type RelayDeps = {
  config: RelayConfig;
  target: 'bun' | 'workers';
  /** upstream HTTP client for token minting, default globalThis.fetch (tests inject a mock) */
  fetch?: typeof fetch;
  /** `GET /room/:roomId` WebSocket upgrade handler (origin already checked by the app). */
  rooms: MiddlewareHandler;
  /** `GET /proxy/google` WebSocket upgrade handler; undefined => 501 JSON `{error:{code:'unsupported',message}}` on this target */
  googleProxy?: MiddlewareHandler;
};

/** Max request body of `POST /token/:provider`. */
export const MAX_TOKEN_BODY_BYTES = 8 * 1024;
/** Provider keys are printable ASCII; anything else cannot be a header value. */
const API_KEY_PATTERN = /^[\x21-\x7e]{1,2048}$/;

function errorBody(code: string, message: string, upstreamStatus?: number) {
  return { error: { code, message, ...(upstreamStatus === undefined ? {} : { upstreamStatus }) } };
}

/** Reads at most `limit` bytes of the request body; `null` when it is larger. */
async function readBodyLimited(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function createApp(deps: RelayDeps): Hono {
  const { config, target } = deps;
  const upstreamFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: config.allowedOrigins.includes('*')
        ? '*'
        : (origin) => (isOriginAllowed(config, origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
      maxAge: 86_400,
    }),
  );

  app.get('/health', (c) =>
    c.json({
      ok: true,
      name: RELAY_NAME,
      target,
      version: RELAY_VERSION,
      features: {
        tokens: Object.keys(TOKEN_PROVIDERS),
        rooms: true,
        googleProxy: deps.googleProxy !== undefined,
      },
    }),
  );

  app.post('/token/:provider', async (c) => {
    const name = c.req.param('provider');
    const provider = Object.hasOwn(TOKEN_PROVIDERS, name) ? TOKEN_PROVIDERS[name] : undefined;
    if (!provider) return c.json(errorBody('unknown-provider', 'Unknown provider'), 404);

    const text = await readBodyLimited(c.req.raw, MAX_TOKEN_BODY_BYTES);
    if (text === null) {
      return c.json(errorBody('payload-too-large', `Body must be at most ${MAX_TOKEN_BODY_BYTES} bytes`), 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return c.json(errorBody('invalid-json', 'Body must be valid JSON'), 400);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return c.json(errorBody('invalid-json', 'Body must be a JSON object'), 400);
    }
    const { apiKey, ...params } = body as Record<string, unknown>;
    if (typeof apiKey !== 'string' || apiKey.length === 0) {
      return c.json(errorBody('missing-api-key', 'apiKey is required'), 400);
    }
    if (!API_KEY_PATTERN.test(apiKey)) {
      return c.json(errorBody('invalid-api-key-format', 'apiKey is not a valid header value'), 400);
    }

    try {
      const result = await provider.mint({
        apiKey,
        params,
        fetch: upstreamFetch,
        upstream: config.upstream,
        timeoutMs: config.upstreamTimeoutMs,
        now: Date.now,
      });
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof TokenError) {
        return c.json(errorBody(error.code, error.message, error.upstreamStatus), error.status);
      }
      // Unknown failure: never include its message (it could carry request data).
      return c.json(errorBody('internal', 'Unexpected error while minting the token'), 500);
    }
  });

  /** Browsers always send `Origin` on WebSocket upgrades; non-browser clients usually omit it. */
  const wsOriginGuard: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isOriginAllowed(config, origin)) {
      return c.json(errorBody('origin-not-allowed', 'Origin is not allowed'), 403);
    }
    await next();
  };

  const upgradeRequired = (c: Context) =>
    c.json(errorBody('upgrade-required', 'Expected a WebSocket upgrade request'), 426);

  app.get(
    '/room/:roomId',
    wsOriginGuard,
    async (c, next) => {
      if (!ROOM_ID_PATTERN.test(c.req.param('roomId') ?? '')) {
        return c.json(errorBody('invalid-room', 'roomId must match [A-Za-z0-9_-]{8,128}'), 400);
      }
      await next();
    },
    deps.rooms,
    upgradeRequired,
  );

  app.get(
    '/proxy/google',
    wsOriginGuard,
    async (c, next) => {
      if (!deps.googleProxy) {
        return c.json(errorBody('unsupported', 'The Google STT proxy is not available on this relay target'), 501);
      }
      return deps.googleProxy(c, next);
    },
    upgradeRequired,
  );

  app.notFound((c) => c.json(errorBody('not-found', 'Not found'), 404));
  app.onError((_error, c) => c.json(errorBody('internal', 'Internal error'), 500));

  return app;
}

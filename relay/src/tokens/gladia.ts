import type { TokenProvider } from './types.ts';
import { objectParam, postJson, requireString } from './upstream.ts';

/**
 * Gladia has no separate token API: `POST /v2/live` creates the session and returns a
 * WebSocket `url` that embeds a session-scoped token. The account key never leaves the relay.
 * Gladia does not document how long the returned URL stays connectable; `expiresAt` is a
 * conservative 60 s window to open the socket.
 */
const CONNECT_WINDOW_MS = 60_000;

export const gladia: TokenProvider = {
  id: 'gladia',
  async mint(ctx) {
    const config = objectParam(ctx.params, 'config') ?? {};
    const res = await postJson(ctx, `${ctx.upstream.gladia}/v2/live`, { 'x-gladia-key': ctx.apiKey }, config);
    return {
      token: requireString(res, 'id'),
      expiresAt: ctx.now() + CONNECT_WINDOW_MS,
      url: requireString(res, 'url'),
    };
  },
};

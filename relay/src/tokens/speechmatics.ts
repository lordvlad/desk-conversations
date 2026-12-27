import type { TokenProvider } from './types.ts';
import { enumParam, intParam, postJson, requireString } from './upstream.ts';

/** https://docs.speechmatics.com/get-started/authentication — temporary JWT for the real-time API. */
export const speechmatics: TokenProvider = {
  id: 'speechmatics',
  async mint(ctx) {
    const ttl = intParam(ctx.params, 'ttl', 60, 86_400) ?? 60;
    // Keys are region-independent; the region only selects which RT endpoint the client connects to.
    const region = enumParam(ctx.params, 'region', ['global', 'eu', 'us', 'au'] as const) ?? 'global';

    const res = await postJson(
      ctx,
      `${ctx.upstream.speechmatics}/v1/jwts?type=rt`,
      { Authorization: `Bearer ${ctx.apiKey}` },
      { ttl },
    );
    return {
      token: requireString(res, 'key_value'),
      expiresAt: ctx.now() + ttl * 1000,
      url: `wss://${region}.rt.speechmatics.com/v2`,
    };
  },
};

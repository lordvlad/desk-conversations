import type { TokenProvider } from './types.ts';
import { intParam, optionalNumber, postJson, requireString } from './upstream.ts';

/** Deepgram answers a bad key with `400 {"err_code":"BAD_REQUEST","err_msg":"Invalid credentials."}`, not 401. */
function isInvalidCredentials(status: number, errorBody: unknown): boolean {
  if (status !== 400 || typeof errorBody !== 'object' || errorBody === null || !('err_msg' in errorBody)) return false;
  return typeof errorBody.err_msg === 'string' && /invalid credentials/i.test(errorBody.err_msg);
}

/** https://developers.deepgram.com/reference/auth/tokens/grant — `Authorization: Token <key>`. */
export const deepgram: TokenProvider = {
  id: 'deepgram',
  async mint(ctx) {
    const ttl = intParam(ctx.params, 'ttlSeconds', 1, 3600) ?? 60;
    const res = await postJson(
      ctx,
      `${ctx.upstream.deepgram}/v1/auth/grant`,
      { Authorization: `Token ${ctx.apiKey}` },
      { ttl_seconds: ttl },
      isInvalidCredentials,
    );
    return {
      token: requireString(res, 'access_token'),
      expiresAt: ctx.now() + (optionalNumber(res, 'expires_in') ?? ttl) * 1000,
      url: 'wss://api.deepgram.com/v1/listen',
    };
  },
};

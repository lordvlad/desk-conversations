import { TokenError, type TokenProvider } from './types.ts';
import { intParam, objectParam, optionalNumber, postJson, requireString } from './upstream.ts';

/** https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create */
export const openai: TokenProvider = {
  id: 'openai',
  async mint(ctx) {
    const session = objectParam(ctx.params, 'session') ?? {};
    if (session.type !== undefined && session.type !== 'transcription') {
      throw new TokenError(400, 'invalid-params', 'session.type must be "transcription"');
    }
    const seconds = intParam(ctx.params, 'expiresInSeconds', 10, 7200) ?? 60;

    const res = await postJson(
      ctx,
      `${ctx.upstream.openai}/v1/realtime/client_secrets`,
      { Authorization: `Bearer ${ctx.apiKey}` },
      { expires_after: { anchor: 'created_at', seconds }, session: { ...session, type: 'transcription' } },
    );
    const expiresAtSeconds = optionalNumber(res, 'expires_at');
    return {
      token: requireString(res, 'value'),
      expiresAt: expiresAtSeconds === undefined ? ctx.now() + seconds * 1000 : expiresAtSeconds * 1000,
    };
  },
};

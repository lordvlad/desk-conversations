import type { AssemblyAiRegion } from '../config.ts';
import type { TokenProvider } from './types.ts';
import { enumParam, intParam, optionalNumber, postJson, requireString } from './upstream.ts';

const STREAMING_HOST: Record<AssemblyAiRegion, string> = {
  default: 'streaming.assemblyai.com',
  us: 'streaming.us.assemblyai.com',
  eu: 'streaming.eu.assemblyai.com',
};

/** AssemblyAI answers a bad key with `404 {"detail":"Invalid API key"}` (observed against the live endpoint). */
function isInvalidApiKey(status: number, errorBody: unknown): boolean {
  if (status !== 404 || typeof errorBody !== 'object' || errorBody === null || !('detail' in errorBody)) return false;
  return typeof errorBody.detail === 'string' && /invalid api key/i.test(errorBody.detail);
}

/** https://www.assemblyai.com/docs/temporary-tokens — `Authorization: <key>` (no Bearer). */
export const assemblyai: TokenProvider = {
  id: 'assemblyai',
  async mint(ctx) {
    const expiresIn = intParam(ctx.params, 'expiresInSeconds', 1, 600) ?? 60;
    const maxSession = intParam(ctx.params, 'maxSessionDurationSeconds', 60, 10_800);
    const region = enumParam(ctx.params, 'region', ['us', 'eu'] as const) ?? 'default';

    const body: Record<string, unknown> = { product: 'streaming', expires_in_seconds: expiresIn };
    if (maxSession !== undefined) body.max_session_duration_seconds = maxSession;

    const res = await postJson(
      ctx,
      `${ctx.upstream.assemblyai[region]}/v1/token`,
      { Authorization: ctx.apiKey },
      body,
      isInvalidApiKey,
    );
    const ttl = optionalNumber(res, 'expires_in_seconds') ?? expiresIn;
    return {
      token: requireString(res, 'token'),
      expiresAt: ctx.now() + ttl * 1000,
      url: `wss://${STREAMING_HOST[region]}/v3/ws`,
    };
  },
};

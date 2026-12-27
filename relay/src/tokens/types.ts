import type { UpstreamConfig } from '../config.ts';

export type MintResult = {
  token: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** WebSocket (or other) endpoint the client should use with the token. */
  url?: string;
};

export type MintContext = {
  /** The user's provider key. Only ever placed into the upstream request header. */
  apiKey: string;
  /** Request body minus `apiKey`. Provider-specific, validated by the provider. */
  params: Record<string, unknown>;
  fetch: typeof fetch;
  upstream: UpstreamConfig;
  timeoutMs: number;
  now: () => number;
};

export type TokenProvider = {
  id: string;
  mint(ctx: MintContext): Promise<MintResult>;
};

export type TokenErrorStatus = 400 | 401 | 404 | 413 | 429 | 502;

/** An error that maps 1:1 onto the documented `{error:{code,message,upstreamStatus?}}` response. */
export class TokenError extends Error {
  readonly status: TokenErrorStatus;
  readonly code: string;
  readonly upstreamStatus: number | undefined;

  constructor(status: TokenErrorStatus, code: string, message: string, upstreamStatus?: number) {
    super(message);
    this.name = 'TokenError';
    this.status = status;
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

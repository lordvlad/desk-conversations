import { MAX_MESSAGE_BYTES, MAX_ROOM_PEERS, ROOM_IDLE_MS } from './rooms/policy.ts';

export const RELAY_NAME = 'deskconv-relay';
export const RELAY_VERSION = '0.1.0';
export const DEFAULT_ALLOWED_ORIGIN = 'https://lordvlad.github.io';

/** AssemblyAI mints on the host of the data zone the session connects to. */
export type AssemblyAiRegion = 'default' | 'us' | 'eu';

/** Upstream provider base URLs (no trailing slash). Tests point these at mock servers. */
export type UpstreamConfig = {
  assemblyai: Record<AssemblyAiRegion, string>;
  speechmatics: string;
  gladia: string;
  deepgram: string;
  openai: string;
};

export type RelayConfig = {
  /** Exact origins (no trailing slash); the single entry `*` allows any origin. */
  allowedOrigins: string[];
  port: number;
  maxRoomPeers: number;
  roomIdleMs: number;
  maxMessageBytes: number;
  /** Enable `WS /proxy/google` (only effective on the Bun target). */
  googleProxy: boolean;
  upstream: UpstreamConfig;
  /** Upstream token-mint timeout. */
  upstreamTimeoutMs: number;
};

export const DEFAULT_UPSTREAM: UpstreamConfig = {
  assemblyai: {
    default: 'https://token.assemblyai.com',
    us: 'https://token.us.assemblyai.com',
    eu: 'https://token.eu.assemblyai.com',
  },
  speechmatics: 'https://mp.speechmatics.com',
  gladia: 'https://api.gladia.io',
  deepgram: 'https://api.deepgram.com',
  openai: 'https://api.openai.com',
};

export const UPSTREAM_TIMEOUT_MS = 10_000;

const FALSY: Record<string, true> = { '0': true, false: true, off: true, no: true };

function positiveInt(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

/** Parses `ALLOWED_ORIGINS`: comma list, trailing slashes dropped, `*` = any. */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
  if (list.length === 0) return [DEFAULT_ALLOWED_ORIGIN];
  return list.includes('*') ? ['*'] : list;
}

/** Builds the relay configuration from environment variables (see relay/README.md). */
export function loadConfig(env: Record<string, string | undefined>): RelayConfig {
  return {
    allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS),
    port: positiveInt(env, 'PORT', 8787),
    maxRoomPeers: positiveInt(env, 'MAX_ROOM_PEERS', MAX_ROOM_PEERS),
    roomIdleMs: positiveInt(env, 'ROOM_IDLE_MS', ROOM_IDLE_MS),
    maxMessageBytes: positiveInt(env, 'MAX_MESSAGE_BYTES', MAX_MESSAGE_BYTES),
    googleProxy: FALSY[(env.GOOGLE_PROXY ?? '').trim().toLowerCase()] !== true,
    upstream: DEFAULT_UPSTREAM,
    upstreamTimeoutMs: UPSTREAM_TIMEOUT_MS,
  };
}

/** True when `origin` (a browser `Origin` header value) is on the allowlist. */
export function isOriginAllowed(config: RelayConfig, origin: string): boolean {
  return config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin);
}

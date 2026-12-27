/**
 * Microsoft Entra ID plumbing that does not need MSAL: token types, the token-source ordering (vault → silent →
 * "sign in again"), and the pure builder of the MSAL configuration. `@azure/msal-browser` itself is imported only by
 * `apps/web/src/features/engine-azure`; it hands this package a {@link AzureTokenProvider}.
 */
import type { Credential } from '@dc/core';
import { SttError } from '../errors';
import type { AzureConfig } from './config';

/** The token audience: Azure AI Speech accepts Entra tokens issued for `https://cognitiveservices.azure.com`. */
export const AZURE_SCOPE = 'https://cognitiveservices.azure.com/.default';
export const DEFAULT_AUTHORITY_HOST = 'https://login.microsoftonline.com';
/** A token with less than this left is refreshed (and not reused from the vault). */
export const TOKEN_MIN_VALIDITY_MS = 5 * 60_000;

/** Entra access token; `expiresAt` is epoch milliseconds. */
export type AzureAccessToken = { token: string; expiresAt: number };

export type AzureTokenProvider = {
  /**
   * A token that is valid for at least {@link TOKEN_MIN_VALIDITY_MS} (or at least not expired, when the identity
   * platform handed out a shorter one). Rejects with a fatal `SttError('oauth-signin-required')` when the user has
   * to sign in again; never starts an interactive flow.
   */
  getAccessToken(): Promise<AzureAccessToken>;
};

export function isTokenFresh(token: AzureAccessToken, now: number, minValidityMs: number = TOKEN_MIN_VALIDITY_MS): boolean {
  return token.token !== '' && token.expiresAt - now >= minValidityMs;
}

/** The vault credential of an Entra sign-in as a token (`undefined` for other kinds or when the expiry is unknown). */
export function tokenFromCredential(credential: Credential | undefined): AzureAccessToken | undefined {
  if (credential?.kind !== 'oauth' || credential.accessToken === '' || credential.expiresAt === undefined) return undefined;
  return { token: credential.accessToken, expiresAt: credential.expiresAt };
}

export function signInRequired(message = 'Sign in with Microsoft again in Settings → Engines'): SttError {
  return new SttError('oauth-signin-required', message, { fatal: true });
}

export type TokenSourceDeps = {
  /** the token saved in the credential vault by the last interactive sign-in (re-read on every call) */
  stored(): Promise<AzureAccessToken | undefined>;
  /** `acquireTokenSilent`; resolves `undefined` (or rejects) when there is no cached account/refresh token in this tab */
  silent(): Promise<AzureAccessToken | undefined>;
  /** wall clock in epoch ms */
  now(): number;
};

/**
 * Token source order: a vault token with more than 5 minutes left → silent refresh (only works inside the page
 * tab that completed the redirect; MSAL's cache lives in that tab's sessionStorage) → fatal `oauth-signin-required`.
 */
export function createAzureTokenProvider(deps: TokenSourceDeps): AzureTokenProvider {
  return {
    async getAccessToken() {
      const stored = await deps.stored().catch(() => undefined);
      if (stored && isTokenFresh(stored, deps.now())) return stored;
      let silent: AzureAccessToken | undefined;
      try {
        silent = await deps.silent();
      } catch {
        silent = undefined;
      }
      if (silent && silent.token !== '' && silent.expiresAt > deps.now()) return silent;
      throw signInRequired();
    },
  };
}

// ───────────────────────── redirect URI + MSAL config ─────────────────────────

export type LocationLike = { origin: string; pathname: string };

/** Registered defaults of DESIGN §10.1. */
export const DEFAULT_REDIRECT_URIS = ['https://lordvlad.github.io/desk-conversations/', 'http://localhost:3000/'];

/**
 * The page itself without hash or query: `<origin><base path>`, with a trailing slash and `index.html` removed.
 * (The app uses hash routing, the authorization response comes back as a query string on this URL.)
 */
export function azureRedirectUri(location: LocationLike): string {
  let path = location.pathname.replace(/\/index\.html$/i, '/');
  if (!path.endsWith('/') && !/\.[a-z0-9]+$/i.test(path.slice(path.lastIndexOf('/') + 1))) path += '/';
  return `${location.origin}${path}`;
}

/** The redirect URIs to register in the Entra app registration: this origin's first, then the documented defaults. */
export function azureRedirectUris(location: LocationLike): string[] {
  return [...new Set([azureRedirectUri(location), ...DEFAULT_REDIRECT_URIS])];
}

/** The authority MSAL talks to: the `authority` override, else `https://login.microsoftonline.com/<tenant>`. */
export function azureAuthority(cfg: Pick<AzureConfig, 'authority' | 'tenantId'>): string {
  const override = cfg.authority.replace(/\/+$/, '');
  return override !== '' ? override : `${DEFAULT_AUTHORITY_HOST}/${cfg.tenantId}`;
}

/** Fields an Entra sign-in still lacks (`tenantId` is not needed when an authority override is set). */
export function missingOAuthFields(cfg: AzureConfig): ('tenantId' | 'clientId' | 'endpoint')[] {
  const missing: ('tenantId' | 'clientId' | 'endpoint')[] = [];
  if (cfg.tenantId === '' && cfg.authority === '') missing.push('tenantId');
  if (cfg.clientId === '') missing.push('clientId');
  if (cfg.endpoint === '') missing.push('endpoint');
  return missing;
}

/** The subset of MSAL's `Configuration` (v5) that is set; structurally compatible, so `new PublicClientApplication(config.configuration)` type-checks. */
export type AzureMsalConfiguration = {
  auth: {
    clientId: string;
    authority: string;
    knownAuthorities?: string[];
    redirectUri: string;
    postLogoutRedirectUri: string;
    /** the response comes back in the query string, because the fragment belongs to the hash router */
    OIDCOptions: { responseMode: 'query' };
  };
  /**
   * MSAL refuses the redirect flow with `memoryStorage` (`in_mem_redirect_unavailable`: the page is gone during the round trip), so
   * its cache (account, tokens incl. the refresh token that enables silent renewal) is the tab-scoped sessionStorage.
   */
  cache: { cacheLocation: 'sessionStorage' };
  system: { allowPlatformBroker: false; allowRedirectInIframe: false };
};

export type AzureMsalSetup = {
  configuration: AzureMsalConfiguration;
  scopes: string[];
  redirectUri: string;
  authority: string;
};

/**
 * MSAL v5 configuration for the auth-code + PKCE **redirect** flow of the user's own SPA app registration.
 * Testing knobs: `authority` (advanced engine setting) redirects MSAL to another OpenID provider; its host is added to
 * `knownAuthorities` so MSAL skips Microsoft's instance discovery. MSAL insists on `https://` for the authority, so a
 * local mock Entra server has to speak TLS (any certificate the browser is told to accept).
 * Throws a fatal `bad-config` SttError when the client id (or tenant) is missing.
 */
export function buildAzureMsalConfig(cfg: AzureConfig, location: LocationLike): AzureMsalSetup {
  if (cfg.clientId === '') throw new SttError('bad-config', 'The Entra application (client) ID is missing', { fatal: true });
  if (cfg.tenantId === '' && cfg.authority === '') throw new SttError('bad-config', 'The Entra tenant ID is missing', { fatal: true });
  const authority = azureAuthority(cfg);
  const redirectUri = azureRedirectUri(location);
  let knownAuthorities: string[] | undefined;
  if (cfg.authority !== '' && !authority.startsWith(DEFAULT_AUTHORITY_HOST)) {
    try {
      knownAuthorities = [new URL(authority).host];
    } catch {
      throw new SttError('bad-config', `The authority "${authority}" is not a valid URL`, { fatal: true });
    }
  }
  return {
    configuration: {
      auth: {
        clientId: cfg.clientId,
        authority,
        ...(knownAuthorities ? { knownAuthorities } : {}),
        redirectUri,
        postLogoutRedirectUri: redirectUri,
        OIDCOptions: { responseMode: 'query' },
      },
      cache: { cacheLocation: 'sessionStorage' },
      system: { allowPlatformBroker: false, allowRedirectInIframe: false },
    },
    scopes: [AZURE_SCOPE],
    redirectUri,
    authority,
  };
}

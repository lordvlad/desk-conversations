import type { IPublicClientApplication } from '@azure/msal-browser';
import { buildAzureMsalConfig, createAzureTokenProvider, missingOAuthFields, parseAzureConfig, tokenFromCredential, type AzureAccessToken, type AzureConfig, type AzureMsalSetup, type AzureTokenProvider } from '@dc/engines';
import { deleteCredential, getCredential, saveCredential, settingsStore } from '@dc/store';
import { createStore } from 'zustand/vanilla';
import { CREDENTIALS_CHANGED } from '../../components/engines/CredentialEditor';
import { ensureVaultReady } from '../../vault';

export const AZURE_ENGINE_ID = 'azure';
/** where to return after the redirect round trip (the app uses hash routing; the authorization response comes back in the query) */
const RETURN_KEY = 'dc.azure.return';
const DEFAULT_RETURN = '#/settings/engines';

export function azureConfig(): AzureConfig {
  return parseAzureConfig(settingsStore.getState().engineConfigs[AZURE_ENGINE_ID]);
}

// ───────────────────────── MSAL client (lazy: the library is only loaded for sign-in) ─────────────────────────

type Client = { key: string; setup: AzureMsalSetup; app: Promise<IPublicClientApplication> };
let client: Client | undefined;

/** One initialized `PublicClientApplication` per distinct MSAL configuration; its sessionStorage cache (this tab only) holds the account and the refresh token for silent renewal. */
function getClient(cfg: AzureConfig): Client {
  const setup = buildAzureMsalConfig(cfg, window.location);
  const key = JSON.stringify(setup.configuration);
  if (client?.key === key) return client;
  const app = import('@azure/msal-browser').then(async ({ PublicClientApplication }) => {
    const instance = new PublicClientApplication(setup.configuration);
    await instance.initialize();
    return instance;
  });
  app.catch(() => {
    if (client?.app === app) client = undefined;
  });
  client = { key, setup, app };
  return client;
}

const msalMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ───────────────────────── UI state ─────────────────────────

export type AzureAuthState = {
  status: 'idle' | 'redirecting' | 'working' | 'done' | 'error' | 'store-failed';
  /** raw error text of the identity platform / MSAL */
  message?: string;
};
export const azureAuthStore = createStore<AzureAuthState>(() => ({ status: 'idle' }));
const setAuth = (s: AzureAuthState) => azureAuthStore.setState(s, true);

// ───────────────────────── sign in / out ─────────────────────────

/** Fields the Entra sign-in still lacks in the current engine settings (empty = ready). */
export function missingSignInFields(): ('tenantId' | 'clientId' | 'endpoint')[] {
  return missingOAuthFields(azureConfig());
}

/** Starts the authorization-code + PKCE flow with a full-page redirect to the Microsoft login page. */
export async function signInWithMicrosoft(): Promise<void> {
  const cfg = azureConfig();
  setAuth({ status: 'redirecting' });
  try {
    const { setup, app } = getClient(cfg);
    const instance = await app;
    // an earlier attempt that was abandoned on the Microsoft page (back button, closed tab) leaves MSAL's
    // "interaction in progress" marker behind; processing a URL without a response clears it
    await instance.handleRedirectPromise({ navigateToLoginRequestUrl: false });
    sessionStorage.setItem(RETURN_KEY, window.location.hash || DEFAULT_RETURN);
    await instance.loginRedirect({ scopes: setup.scopes, redirectStartPage: setup.redirectUri });
  } catch (e) {
    sessionStorage.removeItem(RETURN_KEY);
    setAuth({ status: 'error', message: msalMessage(e) });
  }
}

/** Forgets the saved token and the MSAL account/tokens cached in this tab. (The Microsoft session cookie is left alone.) */
export async function signOutOfMicrosoft(): Promise<void> {
  await deleteCredential(AZURE_ENGINE_ID);
  const pending = client?.app;
  client = undefined;
  if (pending) {
    try {
      await (await pending).clearCache();
    } catch {
      // nothing cached
    }
  }
  setAuth({ status: 'idle' });
  window.dispatchEvent(new Event(CREDENTIALS_CHANGED));
}

// ───────────────────────── coming back from the redirect ─────────────────────────

/** `?code=…&state=…` (or `?error=…&state=…`) of an authorization response that this app started. */
export function hasPendingRedirect(search: string, stored: string | null): boolean {
  if (stored === null) return false;
  const p = new URLSearchParams(search);
  return p.has('state') && (p.has('code') || p.has('error'));
}

/**
 * Processes the authorization response (if the page was opened by one): exchanges the code for a token, stores it in the
 * encrypted vault, removes the response from the address bar and returns to where the sign-in began.
 */
export async function completeRedirectIfPending(): Promise<void> {
  const stored = sessionStorage.getItem(RETURN_KEY);
  if (!hasPendingRedirect(window.location.search, stored)) return;
  setAuth({ status: 'working' });
  const returnHash = stored ?? DEFAULT_RETURN;
  let token: AzureAccessToken | undefined;
  try {
    const { app } = getClient(azureConfig());
    const instance = await app;
    // the app uses hash routing, so MSAL must process the response where it is instead of navigating back first
    const result = await instance.handleRedirectPromise({ navigateToLoginRequestUrl: false });
    if (result) {
      instance.setActiveAccount(result.account);
      token = { token: result.accessToken, expiresAt: result.expiresOn ? result.expiresOn.getTime() : Date.now() + 3_600_000 };
    }
  } catch (e) {
    setAuth({ status: 'error', message: msalMessage(e) });
  } finally {
    sessionStorage.removeItem(RETURN_KEY);
    window.history.replaceState(null, '', `${window.location.pathname}${returnHash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
  if (!token) {
    if (azureAuthStore.getState().status === 'working') setAuth({ status: 'error', message: 'No sign-in response received' });
    return;
  }
  if (!(await ensureVaultReady())) {
    setAuth({ status: 'store-failed' });
    return;
  }
  try {
    await saveCredential(AZURE_ENGINE_ID, { kind: 'oauth', accessToken: token.token, expiresAt: token.expiresAt });
    setAuth({ status: 'done' });
    window.dispatchEvent(new Event(CREDENTIALS_CHANGED));
  } catch {
    setAuth({ status: 'store-failed' });
  }
}

// ───────────────────────── token provider for the engine ─────────────────────────

/**
 * Hands the engine fresh Entra tokens during a session: the vault token while it has more than 5 minutes left, then a
 * silent MSAL refresh (works in the tab that completed the sign-in, also across reloads: MSAL's cache is that tab's sessionStorage), else the
 * engine reports `oauth-signin-required`.
 */
export const azureTokenProvider: AzureTokenProvider = createAzureTokenProvider({
  now: () => Date.now(),
  stored: async () => tokenFromCredential(await getCredential(AZURE_ENGINE_ID)),
  silent: async () => {
    const cfg = azureConfig();
    if (missingOAuthFields(cfg).length > 0) return undefined;
    const { setup, app } = getClient(cfg);
    const instance = await app;
    const account = instance.getActiveAccount() ?? instance.getAllAccounts()[0];
    if (!account) return undefined;
    const result = await instance.acquireTokenSilent({ scopes: setup.scopes, account });
    return { token: result.accessToken, expiresAt: result.expiresOn ? result.expiresOn.getTime() : 0 };
  },
});


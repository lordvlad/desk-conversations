/**
 * Service-worker registration + the one-time reload that makes the page cross-origin isolated (§10.1).
 *
 * Flow on a first visit: register → SW installs, activates and claims the page → we reload exactly once (the
 * reload is served by the SW with COOP/COEP headers). The reload is guarded by a sessionStorage flag so it can never
 * loop; if the page is still not isolated afterwards the state becomes `not-isolated-after-reload`.
 */
import { COI_RELOAD_FLAG, notifyIsolationChange, reportIsolationFlags } from './isolation';

type ListenerTarget = { addEventListener(type: string, listener: () => void): void };
export type WorkerLike = ListenerTarget & { readonly state: string };
export type RegistrationLike = {
  readonly installing: WorkerLike | null;
  readonly waiting: WorkerLike | null;
  readonly active: WorkerLike | null;
};
export type SwContainerLike = ListenerTarget & {
  readonly controller: unknown;
  register(url: string): Promise<RegistrationLike>;
  readonly ready: Promise<unknown>;
  getRegistrations(): Promise<readonly { unregister(): Promise<boolean> }[]>;
};
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type ReloadGuard = {
  /** true exactly once per tab (until `clear`): the caller may reload now. false if already used or not persistable. */
  acquire(): boolean;
  clear(): void;
};

/**
 * Persists "we already reloaded" in sessionStorage. If the flag cannot be persisted (storage blocked) a reload
 * would loop, so `acquire` refuses.
 */
export function createReloadGuard(storage: StorageLike | undefined, flag = COI_RELOAD_FLAG): ReloadGuard {
  return {
    acquire() {
      if (!storage) return false;
      try {
        if (storage.getItem(flag) === '1') return false;
        storage.setItem(flag, '1');
        return storage.getItem(flag) === '1';
      } catch {
        return false;
      }
    },
    clear() {
      try {
        storage?.removeItem(flag);
      } catch {
        /* storage unavailable: nothing to clear */
      }
    },
  };
}

export type RegistrarDeps = {
  container: SwContainerLike | undefined;
  secureContext: boolean;
  /** `?nosw` on localhost */
  disabled: boolean;
  swUrl: string;
  isIsolated: () => boolean;
  guard: ReloadGuard;
  reload: () => void;
  setFlags: (patch: { registrationFailed?: boolean; swDisabled?: boolean; reloadPending?: boolean }) => void;
  notify: () => void;
};

export type Registrar = {
  register(): Promise<void>;
  /** `cb` runs when a NEW service worker takes control of a page that already had one (an update, not first install). */
  onSwUpdated(cb: () => void): () => void;
};

export function createRegistrar(deps: RegistrarDeps): Registrar {
  const updateListeners = new Set<() => void>();
  let started = false;

  /** Reload once if (and only if) the page is not isolated and this tab has not reloaded for it yet. */
  function reloadForIsolation(): boolean {
    if (deps.isIsolated() || !deps.guard.acquire()) return false;
    deps.setFlags({ reloadPending: true });
    deps.reload();
    return true;
  }

  async function register(): Promise<void> {
    if (started) return;
    started = true;
    const { container } = deps;

    if (deps.disabled) {
      deps.setFlags({ swDisabled: true });
      if (container) for (const r of await container.getRegistrations()) await r.unregister();
      return;
    }
    if (!container || !deps.secureContext) {
      deps.notify();
      return;
    }
    if (deps.isIsolated()) deps.guard.clear();

    let hadController = !!container.controller;
    container.addEventListener('controllerchange', () => {
      const isUpdate = hadController;
      hadController = true;
      deps.notify();
      if (reloadForIsolation()) return;
      if (isUpdate) for (const cb of [...updateListeners]) cb();
    });

    let registration: RegistrationLike;
    try {
      registration = await container.register(deps.swUrl);
    } catch {
      deps.setFlags({ registrationFailed: true });
      return;
    }

    // An install that fails (e.g. a precache URL 404s) ends in `redundant` and `ready` would never resolve.
    const pending = registration.installing ?? registration.waiting;
    if (pending && !registration.active) {
      const failed = (): void => {
        if (pending.state === 'redundant' && !registration.active) deps.setFlags({ registrationFailed: true });
      };
      pending.addEventListener('statechange', failed);
      failed();
    }

    await container.ready;
    // Active worker: either it already controls this page (reload to get isolation headers) or it will control the
    // next navigation (hard reload / first claim lost). Both are fixed by one reload.
    reloadForIsolation();
    deps.notify();
  }

  return {
    register,
    onSwUpdated(cb) {
      updateListeners.add(cb);
      return () => {
        updateListeners.delete(cb);
      };
    },
  };
}

let singleton: Registrar | undefined;

/** The Capacitor app bundles every asset and gets cross-origin isolation from its WebView client, so no worker. */
function nativeShell(): boolean {
  return (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true;
}

function localhostNoSw(): boolean {
  const { hostname, search } = window.location;
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  return local && new URLSearchParams(search).has('nosw');
}

function defaultRegistrar(): Registrar {
  singleton ??= createRegistrar({
    container: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
    secureContext: window.isSecureContext,
    disabled: nativeShell() || localhostNoSw(),
    swUrl: new URL('sw.js', document.baseURI).href,
    isIsolated: () => window.crossOriginIsolated,
    guard: createReloadGuard(safeSessionStorage()),
    reload: () => window.location.reload(),
    setFlags: reportIsolationFlags,
    notify: notifyIsolationChange,
  });
  return singleton;
}

function safeSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Registers `sw.js` next to the page (scope = its directory) and performs the one-time isolation reload. */
export function registerServiceWorker(): Promise<void> {
  return defaultRegistrar().register();
}

/** Subscribe to "a new version of the app is active — reload to use it". Returns the unsubscribe function. */
export function onSwUpdated(cb: () => void): () => void {
  return defaultRegistrar().onSwUpdated(cb);
}

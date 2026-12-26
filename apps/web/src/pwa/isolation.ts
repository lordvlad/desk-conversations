/**
 * Cross-origin isolation state for the diagnostics panel (Settings → Advanced → Diagnostics) and the audio bus
 * (SharedArrayBuffer rings need `crossOriginIsolated`; without it the app runs in non-SAB fallback mode).
 */
import { readBasePath } from './basePath';

export { normalizeBasePath } from './basePath';

/** sessionStorage flag: the page has already been reloaded once to pick up the SW's COOP/COEP headers. */
export const COI_RELOAD_FLAG = 'dc.coi.reloaded';

export type IsolationStateName =
  | 'isolated'
  | 'reloading'
  | 'no-service-worker'
  | 'sw-registration-failed'
  | 'not-isolated-after-reload'
  | 'insecure-context';

export type IsolationInfo = {
  state: IsolationStateName;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  swControlled: boolean;
  swVersion?: string;
};

export type IsolationFacts = {
  secureContext: boolean;
  swSupported: boolean;
  /** service worker deliberately off (`?nosw` on localhost) */
  swDisabled: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  swControlled: boolean;
  registrationFailed: boolean;
  /** a reload for isolation has been triggered by this page load and is about to happen */
  reloadPending: boolean;
  /** this tab was already reloaded once for isolation (sessionStorage flag) */
  reloadedOnce: boolean;
};

export function deriveIsolationState(f: IsolationFacts): IsolationStateName {
  if (f.crossOriginIsolated) return 'isolated';
  if (!f.secureContext) return 'insecure-context';
  if (!f.swSupported || f.swDisabled) return 'no-service-worker';
  if (f.registrationFailed) return 'sw-registration-failed';
  if (f.reloadPending) return 'reloading';
  if (f.reloadedOnce) return 'not-isolated-after-reload';
  return 'reloading';
}

type Listener = () => void;

/** Mutable bits reported by register.ts. */
const flags = { registrationFailed: false, swDisabled: false, reloadPending: false };
let swVersion: string | undefined;
let snapshot: IsolationInfo | undefined;
const listeners = new Set<Listener>();
let controllerWatch = false;

const g = globalThis as {
  isSecureContext?: boolean;
  crossOriginIsolated?: boolean;
  SharedArrayBuffer?: unknown;
  navigator?: { serviceWorker?: ServiceWorkerContainer };
  sessionStorage?: Storage;
};

function reloadedOnce(): boolean {
  try {
    return g.sessionStorage?.getItem(COI_RELOAD_FLAG) === '1';
  } catch {
    return false;
  }
}

function readFacts(): IsolationFacts {
  const sw = g.navigator?.serviceWorker;
  return {
    secureContext: g.isSecureContext === true,
    swSupported: sw !== undefined,
    swDisabled: flags.swDisabled,
    crossOriginIsolated: g.crossOriginIsolated === true,
    sharedArrayBuffer: typeof g.SharedArrayBuffer === 'function',
    swControlled: !!sw?.controller,
    registrationFailed: flags.registrationFailed,
    reloadPending: flags.reloadPending,
    reloadedOnce: reloadedOnce(),
  };
}

export function toIsolationInfo(facts: IsolationFacts, version?: string): IsolationInfo {
  const info: IsolationInfo = {
    state: deriveIsolationState(facts),
    crossOriginIsolated: facts.crossOriginIsolated,
    sharedArrayBuffer: facts.sharedArrayBuffer,
    swControlled: facts.swControlled,
  };
  if (version !== undefined) info.swVersion = version;
  return info;
}

const sameInfo = (a: IsolationInfo, b: IsolationInfo): boolean =>
  a.state === b.state &&
  a.crossOriginIsolated === b.crossOriginIsolated &&
  a.sharedArrayBuffer === b.sharedArrayBuffer &&
  a.swControlled === b.swControlled &&
  a.swVersion === b.swVersion;

/** Current state. The returned object is referentially stable while nothing changed (usable with `useSyncExternalStore`). */
export function getIsolationState(): IsolationInfo {
  const next = toIsolationInfo(readFacts(), swVersion);
  if (snapshot && sameInfo(snapshot, next)) return snapshot;
  snapshot = next;
  return snapshot;
}

/** Called by register.ts (and internally) whenever a fact may have changed. */
export function notifyIsolationChange(): void {
  for (const l of [...listeners]) l();
}

/** register.ts reports what it learned; the derived state follows. */
export function reportIsolationFlags(patch: Partial<typeof flags>): void {
  Object.assign(flags, patch);
  notifyIsolationChange();
}

/** Asks the controlling SW for its build version (`getVersion` message). Resolves `undefined` without a controller. */
export function requestSwVersion(timeoutMs = 2000): Promise<string | undefined> {
  const controller = g.navigator?.serviceWorker?.controller;
  if (!controller || typeof MessageChannel === 'undefined') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(undefined);
    }, timeoutMs);
    channel.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      const data = e.data as { type?: string; version?: unknown } | null;
      resolve(data?.type === 'version' && typeof data.version === 'string' ? data.version : undefined);
    };
    controller.postMessage({ type: 'getVersion' }, [channel.port2]);
  });
}

async function refreshVersion(): Promise<void> {
  const v = await requestSwVersion();
  if (v !== swVersion) {
    swVersion = v;
    notifyIsolationChange();
  }
}

/** Subscribe to state changes (SW takeover, registration failure, version arrival). Returns the unsubscribe function. */
export function subscribeIsolation(cb: Listener): () => void {
  listeners.add(cb);
  const container = g.navigator?.serviceWorker;
  if (container && !controllerWatch) {
    controllerWatch = true;
    container.addEventListener('controllerchange', () => {
      notifyIsolationChange();
      void refreshVersion();
    });
  }
  void refreshVersion();
  return () => {
    listeners.delete(cb);
  };
}

/** The base path the app was built for (`/` or e.g. `/desk-conversations/`), from `<meta name="dc-base">`. */
export function appBasePath(): string {
  return readBasePath(typeof document === 'undefined' ? undefined : document);
}

/**
 * Platform abstraction. Everything that differs between the web PWA and the Capacitor app
 * goes through `platform`. P8 calls `setPlatform(capacitorPlatform)` before the app renders.
 */

export type KeepAwakeHandle = { release(): Promise<void> };

export interface Platform {
  readonly id: 'web' | 'android' | 'ios';
  readonly isNative: boolean;
  http: {
    /** Web: window.fetch (CORS applies). Native: CapacitorHttp-backed, no CORS. */
    fetch(input: string | URL, init?: RequestInit): Promise<Response>;
  };
  secureStorage: {
    /** Web: origin-scoped IndexedDB, NOT hardware backed. Native: Android Keystore. */
    readonly hardwareBacked: boolean;
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };
  haptics: {
    readonly supported: boolean;
    /** ms or on/off pattern; returns false if unsupported. */
    vibrate(pattern: number | number[]): boolean;
  };
  wakeLock: {
    readonly supported: boolean;
    /** Keeps the screen on; re-acquires after tab visibility changes until released. `null` if unsupported. */
    acquire(): Promise<KeepAwakeHandle | null>;
  };
}

const IDB_NAME = 'dc-secure';
const IDB_STORE = 'kv';

function openKv(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kv<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openKv();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(IDB_STORE, mode).objectStore(IDB_STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export function createWebPlatform(): Platform {
  const g = globalThis as typeof globalThis & { navigator?: Navigator; document?: Document };
  return {
    id: 'web',
    isNative: false,
    http: { fetch: (input, init) => globalThis.fetch(input, init) },
    secureStorage: {
      hardwareBacked: false,
      async get(key) {
        return ((await kv('readonly', (s) => s.get(key))) as string | undefined) ?? null;
      },
      async set(key, value) {
        await kv('readwrite', (s) => s.put(value, key));
      },
      async remove(key) {
        await kv('readwrite', (s) => s.delete(key));
      },
    },
    haptics: {
      get supported() {
        return typeof g.navigator?.vibrate === 'function';
      },
      vibrate(pattern) {
        return typeof g.navigator?.vibrate === 'function' ? g.navigator.vibrate(pattern) : false;
      },
    },
    wakeLock: {
      get supported() {
        return !!g.navigator && 'wakeLock' in g.navigator;
      },
      async acquire() {
        const nav = g.navigator;
        if (!nav || !('wakeLock' in nav)) return null;
        let released = false;
        let sentinel: WakeLockSentinel | null = null;
        const grab = async () => {
          if (released || g.document?.visibilityState !== 'visible') return;
          try {
            sentinel = await nav.wakeLock.request('screen');
          } catch {
            sentinel = null;
          }
        };
        const onVisible = () => void grab();
        g.document?.addEventListener('visibilitychange', onVisible);
        await grab();
        return {
          async release() {
            released = true;
            g.document?.removeEventListener('visibilitychange', onVisible);
            await sentinel?.release().catch(() => undefined);
            sentinel = null;
          },
        };
      },
    },
  };
}

let current: Platform | undefined;

export function setPlatform(p: Platform): void {
  current = p;
}
export function getPlatform(): Platform {
  return (current ??= createWebPlatform());
}

/** Delegating singleton: `platform.isNative`, `platform.http.fetch(...)`, … always hit the active implementation. */
export const platform: Platform = {
  get id() {
    return getPlatform().id;
  },
  get isNative() {
    return getPlatform().isNative;
  },
  get http() {
    return getPlatform().http;
  },
  get secureStorage() {
    return getPlatform().secureStorage;
  },
  get haptics() {
    return getPlatform().haptics;
  },
  get wakeLock() {
    return getPlatform().wakeLock;
  },
};

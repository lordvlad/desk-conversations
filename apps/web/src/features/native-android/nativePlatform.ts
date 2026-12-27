import type { KeepAwakeHandle, Platform } from '@dc/platform';
import { createNativeFetch, type NativeFetchDeps } from './nativeHttp';
import { ForegroundAudioService, type ForegroundAudioServicePlugin } from './plugins/foregroundAudioService';
import { Haptics, type HapticsPlugin } from './plugins/haptics';
import { SecureStore, type SecureStorePlugin } from './plugins/secureStore';

export type NativePlatformDeps = {
  http?: NativeFetchDeps;
  secureStore?: Pick<SecureStorePlugin, 'get' | 'set' | 'remove' | 'isHardwareBacked'>;
  haptics?: Pick<HapticsPlugin, 'hasVibrator' | 'vibrate'>;
  foreground?: Pick<ForegroundAudioServicePlugin, 'keepScreenOn'>;
};

/** The platform plus a promise that settles when the async probes (`hardwareBacked`, `haptics.supported`) are known. */
export type NativePlatform = Platform & { readonly ready: Promise<void> };

/** Capacitor `Platform`: CapacitorHttp fetch, Android Keystore secure storage, Vibrator haptics, FLAG_KEEP_SCREEN_ON wake lock. */
export function createNativePlatform(deps: NativePlatformDeps = {}): NativePlatform {
  const secureStore = deps.secureStore ?? SecureStore;
  const haptics = deps.haptics ?? Haptics;
  const foreground = deps.foreground ?? ForegroundAudioService;

  let hardwareBacked = false;
  let vibrator = false;
  const ready = Promise.all([
    secureStore.isHardwareBacked().then(
      (r) => {
        hardwareBacked = r.hardwareBacked;
      },
      () => undefined,
    ),
    haptics.hasVibrator().then(
      (r) => {
        vibrator = r.supported;
      },
      () => undefined,
    ),
  ]).then(() => undefined);

  // several holders (e.g. live view + a dialog) share one window flag; the last release clears it
  let holders = 0;
  const wakeLock: Platform['wakeLock'] = {
    supported: true,
    async acquire(): Promise<KeepAwakeHandle | null> {
      try {
        if (holders === 0) await foreground.keepScreenOn({ enabled: true });
      } catch {
        return null;
      }
      holders++;
      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;
          if (--holders === 0) await foreground.keepScreenOn({ enabled: false }).catch(() => undefined);
        },
      };
    },
  };

  return {
    id: 'android',
    isNative: true,
    ready,
    http: { fetch: createNativeFetch(deps.http) },
    secureStorage: {
      get hardwareBacked() {
        return hardwareBacked;
      },
      async get(key) {
        return (await secureStore.get({ key })).value;
      },
      async set(key, value) {
        await secureStore.set({ key, value });
      },
      async remove(key) {
        await secureStore.remove({ key });
      },
    },
    haptics: {
      get supported() {
        return vibrator;
      },
      vibrate(pattern) {
        if (!vibrator) return false;
        // the native side takes the navigator.vibrate convention ([vibrate, pause, vibrate, …]) and adds the leading delay itself
        const p = typeof pattern === 'number' ? [pattern] : [...pattern];
        haptics.vibrate({ pattern: p }).catch(() => undefined);
        return true;
      },
    },
    wakeLock,
  };
}

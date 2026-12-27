import type { PluginListenerHandle } from '@capacitor/core';
import type { SessionHookDef } from '../../session/hooks';
import type { ForegroundAudioServicePlugin } from '../native-android/plugins/foregroundAudioService';

export type ForegroundService = Pick<
  ForegroundAudioServicePlugin,
  'start' | 'stop' | 'keepScreenOn' | 'checkPermissions' | 'requestPermissions' | 'addListener'
>;

export type ForegroundStrings = { title: string; text: string; textPlayback: string; stop: string };

export type ForegroundHookDeps = {
  service: ForegroundService;
  config(): { foregroundService: boolean; keepScreenOn: boolean };
  strings(): ForegroundStrings;
  /** reports whether a call-audio source exists; must call `cb` once immediately; returns the unsubscribe */
  watchPlayback(cb: (active: boolean) => void): () => void;
  warn(message: string, error: unknown): void;
};

/** The subset of `CaptionSession` this hook uses. */
export type StoppableSession = { stop(): Promise<void> };

/**
 * Session hook: while a session runs, keeps capture alive with a foreground service (notification + wake lock),
 * mirrors the "keep screen on" preference, ends the session when the user taps Stop in the notification and
 * switches the service to `mic+playback` while a call-audio source exists. Failures never block the session.
 */
export function createForegroundSessionHook(deps: ForegroundHookDeps): SessionHookDef {
  return {
    id: 'android-foreground',
    onStart(session: StoppableSession) {
      const cfg = deps.config();
      if (!cfg.foregroundService && !cfg.keepScreenOn) return;
      const { service } = deps;

      let disposed = false;
      let serviceRunning = false;
      let screenOn = false;
      let playback = false;
      let stopListener: PluginListenerHandle | undefined;
      // every native call that must be ordered against the cleanup goes through this chain
      let chain: Promise<void> = Promise.resolve();
      const enqueue = (fn: () => Promise<void>) => {
        chain = chain.then(fn).catch((e: unknown) => deps.warn('foreground service', e));
      };

      const startService = async () => {
        const s = deps.strings();
        await service.start({
          mode: playback ? 'mic+playback' : 'mic',
          title: s.title,
          text: playback ? s.textPlayback : s.text,
          stopLabel: s.stop,
        });
        serviceRunning = true;
      };

      const unwatch = cfg.foregroundService
        ? deps.watchPlayback((active) => {
            if (active === playback) return;
            playback = active;
            enqueue(async () => {
              if (!disposed && serviceRunning) await startService();
            });
          })
        : undefined;

      if (cfg.keepScreenOn) {
        enqueue(async () => {
          if (disposed) return;
          await service.keepScreenOn({ enabled: true });
          screenOn = true;
        });
      }

      if (cfg.foregroundService) {
        void (async () => {
          // the permission step may wait for the user: it is deliberately not part of `chain`, so stopping the
          // session never waits for a system dialog
          try {
            const { notifications } = await service.checkPermissions();
            if (notifications === 'prompt' || notifications === 'prompt-with-rationale') await service.requestPermissions();
          } catch (e) {
            deps.warn('notification permission', e);
          }
          if (disposed) return;
          enqueue(async () => {
            if (disposed) return;
            stopListener = await service.addListener('stopRequested', () => {
              session.stop().catch((e: unknown) => deps.warn('stop from notification', e));
            });
            await startService();
          });
        })();
      }

      return async () => {
        disposed = true;
        unwatch?.();
        await chain;
        if (stopListener) await stopListener.remove().catch(() => undefined);
        if (serviceRunning) {
          serviceRunning = false;
          await service.stop().catch((e: unknown) => deps.warn('stop foreground service', e));
        }
        if (screenOn) {
          screenOn = false;
          await service.keepScreenOn({ enabled: false }).catch((e: unknown) => deps.warn('release screen on', e));
        }
      };
    },
  };
}

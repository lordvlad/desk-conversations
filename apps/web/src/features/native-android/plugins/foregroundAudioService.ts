import { registerPlugin, type PermissionState, type PluginListenerHandle } from '@capacitor/core';

export type ForegroundMode = 'mic' | 'playback' | 'mic+playback';

/** Foreground service that keeps capture alive with the screen off (Kotlin: plugins/ForegroundAudioServicePlugin). */
export interface ForegroundAudioServicePlugin {
  /** strings come from the web UI (localized); native resources are the fallback */
  start(o: { mode: ForegroundMode; title?: string; text?: string; stopLabel?: string }): Promise<void>;
  update(o: { title?: string; text?: string }): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<{ running: boolean }>;
  /** FLAG_KEEP_SCREEN_ON on the activity window (the native wake-lock equivalent) */
  keepScreenOn(o: { enabled: boolean }): Promise<void>;
  checkPermissions(): Promise<{ notifications: PermissionState }>;
  requestPermissions(): Promise<{ notifications: PermissionState }>;
  /** the user tapped Stop in the notification */
  addListener(ev: 'stopRequested', cb: () => void): Promise<PluginListenerHandle>;
}

export const ForegroundAudioService = registerPlugin<ForegroundAudioServicePlugin>('ForegroundAudioService');

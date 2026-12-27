import { settingsStore } from '@dc/store';
import { i18next } from '../../i18n';
import { sessionStatusStore } from '../../session/status';
import { createForegroundSessionHook, type ForegroundStrings } from './foregroundService';
import { ForegroundAudioService } from '../native-android/plugins/foregroundAudioService';
import { DEFAULT_FOREGROUND_SERVICE, DEFAULT_KEEP_SCREEN_ON, EXTRA_FOREGROUND_SERVICE, EXTRA_KEEP_SCREEN_ON } from './native';

/** Reads the feature's two switches from the settings extras. */
export function readAndroidConfig(): { foregroundService: boolean; keepScreenOn: boolean } {
  const s = settingsStore.getState();
  return {
    foregroundService: s.getExtra<boolean>(EXTRA_FOREGROUND_SERVICE, DEFAULT_FOREGROUND_SERVICE) === true,
    keepScreenOn: s.getExtra<boolean>(EXTRA_KEEP_SCREEN_ON, DEFAULT_KEEP_SCREEN_ON) === true,
  };
}

/** Localized notification texts (`android:fgs.*`), resolved when the service starts. */
export function readForegroundStrings(): ForegroundStrings {
  const t = (key: string) => i18next.t(`android:fgs.${key}` as never) as string;
  return { title: t('title'), text: t('text'), textPlayback: t('textPlayback'), stop: t('stop') };
}

/** True while a call-audio source is attached and not closed (reads the session status store). */
export function watchPlaybackSources(cb: (active: boolean) => void): () => void {
  const has = () => Object.values(sessionStatusStore.getState().sources).some((s) => s.kind === 'playback' && s.state !== 'closed');
  cb(has());
  return sessionStatusStore.subscribe(() => cb(has()));
}

/** The registered hook: real plugin, settings extras, i18n and session status wired in. */
export const androidForegroundHook = createForegroundSessionHook({
  service: ForegroundAudioService,
  config: readAndroidConfig,
  strings: readForegroundStrings,
  watchPlayback: watchPlaybackSources,
  warn: (message, error) => console.warn(`[android] ${message}`, error),
});

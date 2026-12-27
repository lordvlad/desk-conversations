import type { SpeechSupport } from '../native-android/plugins/nativeSpeechRecognizer';

/** `SpeechRecognizer.checkRecognitionSupport` / `triggerModelDownload` exist from Android 13. */
export const SPEECH_PACK_MIN_API = 33;

export type SpeechPackView = 'checking' | 'unavailable' | 'needsApi' | SpeechSupport;

/** State of the system recognizer's on-device pack for one language, from the plugin's answers (`undefined` = not yet known). */
export function speechPackView(i: {
  available: boolean | undefined;
  apiLevel: number | undefined;
  onDevice: SpeechSupport | undefined;
}): SpeechPackView {
  if (i.available === undefined || i.apiLevel === undefined) return 'checking';
  if (!i.available) return 'unavailable';
  if (i.apiLevel < SPEECH_PACK_MIN_API) return 'needsApi';
  return i.onDevice ?? 'checking';
}

export const canDownloadSpeechPack = (view: SpeechPackView): boolean => view === 'downloadable';
/** the pack is being installed → poll for the result */
export const isSpeechPackPending = (view: SpeechPackView): boolean => view === 'downloading';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import { defaultSpeechLanguage } from '../../i18n';
import { useSettings } from '../../state/hooks';
import {
  getInstalledModelsState,
  refreshInstalledModels,
  subscribeInstalledModels,
} from '../native-android/installedModels';
import { NativeSpeechRecognizer, type SpeechSupport } from '../native-android/plugins/nativeSpeechRecognizer';
import { PlaybackCapture } from '../native-android/plugins/playbackCapture';
import { SecureStore } from '../native-android/plugins/secureStore';
import { loadDeviceInfo, type DeviceInfo } from './deviceStatus';
import { modelController } from './modelController';
import { DEFAULT_FOREGROUND_SERVICE, DEFAULT_KEEP_SCREEN_ON, EXTRA_FOREGROUND_SERVICE, EXTRA_KEEP_SCREEN_ON } from './native';
import { speechPackView, isSpeechPackPending, type SpeechPackView } from './speechPack';

/** Installed sherpa models (shared store of the platform layer); refreshed once on mount. */
export function useInstalledModels() {
  const state = useSyncExternalStore(subscribeInstalledModels, getInstalledModelsState, getInstalledModelsState);
  useEffect(() => {
    void refreshInstalledModels();
  }, []);
  return state;
}

export const useModelOps = () => useStore(modelController.store);

export function useAndroidSwitches() {
  const foregroundService = useSettings((s) => s.getExtra<boolean>(EXTRA_FOREGROUND_SERVICE, DEFAULT_FOREGROUND_SERVICE) === true);
  const keepScreenOn = useSettings((s) => s.getExtra<boolean>(EXTRA_KEEP_SCREEN_ON, DEFAULT_KEEP_SCREEN_ON) === true);
  return { foregroundService, keepScreenOn };
}

/** The speech language of the next session (BCP-47). */
export function useSessionLanguage(): string {
  const setting = useSettings((s) => s.speechLanguage);
  return setting ?? defaultSpeechLanguage();
}

/** One-shot device facts for the status list. */
export function useDeviceInfo(): DeviceInfo | undefined {
  const [info, setInfo] = useState<DeviceInfo>();
  useEffect(() => {
    let alive = true;
    void loadDeviceInfo({
      recognizer: () => NativeSpeechRecognizer.isAvailable(),
      keystore: () => SecureStore.isHardwareBacked(),
      playback: () => PlaybackCapture.isSupported(),
    }).then((i) => alive && setInfo(i));
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

const POLL_MS = 2000;

/** Availability of the on-device pack of the system recognizer for `language`; polls while a download runs. */
export function useSpeechPack(language: string) {
  const [available, setAvailable] = useState<boolean>();
  const [apiLevel, setApiLevel] = useState<number>();
  const [onDevice, setOnDevice] = useState<SpeechSupport>();
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const a = await NativeSpeechRecognizer.isAvailable();
      setFailed(false);
      setAvailable(a.available);
      setApiLevel(a.apiLevel);
      if (a.available) setOnDevice((await NativeSpeechRecognizer.checkSupport({ language })).onDevice);
    } catch {
      setFailed(true);
    }
  }, [language]);

  useEffect(() => {
    setOnDevice(undefined);
    setFailed(false);
    void refresh();
  }, [refresh]);

  const view: SpeechPackView = failed ? 'unknown' : speechPackView({ available, apiLevel, onDevice });
  const pending = isSpeechPackPending(view);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [pending, refresh]);

  return { view, refresh };
}

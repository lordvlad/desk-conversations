import { extendRuntimeEnv, getRuntimeEnv } from '@dc/core';
import { ForegroundAudioService, type ForegroundAudioServicePlugin } from './plugins/foregroundAudioService';
import { NativeSpeechRecognizer, type NativeSpeechRecognizerPlugin } from './plugins/nativeSpeechRecognizer';
import { PlaybackCapture, type PlaybackCapturePlugin } from './plugins/playbackCapture';
import { SecureStore, type SecureStorePlugin } from './plugins/secureStore';
import { SherpaOnnxEngine, type SherpaOnnxEnginePlugin } from './plugins/sherpaOnnxEngine';

/** Facts published in `RuntimeEnv.extra` for `capabilities(env)` / `unavailableReason(env)` and the UI. */
export type NativeFlags = {
  /** the async probes have answered; `unavailableReason` stays silent before that */
  probed: boolean;
  /** `android.speech.SpeechRecognizer` exists on this device */
  nativeSpeech: boolean;
  /** the recognizer offers on-device recognition (API 31+) */
  nativeSpeechOnDevice: boolean;
  /** the SherpaOnnxEngine plugin responds */
  sherpa: boolean;
  /** Google Cloud STT over native gRPC (no browser CORS/WebSocket limits): always available in the app */
  nativeGoogleStt: boolean;
  /** AudioPlaybackCapture (API 29+) */
  playbackCapture: boolean;
  /** the foreground-service plugin responds */
  foregroundService: boolean;
  /** vault key is wrapped by a StrongBox/TEE Keystore key */
  hardwareKeystore: boolean;
  /** installed Sherpa ASR model ids (kept in sync with `installedModels`) */
  sherpaAsrModelIds: string[];
  apiLevel: number;
};

/** Values before the async probes have answered; Google STT is native-side and needs no probe. */
export const INITIAL_NATIVE_FLAGS: NativeFlags = {
  probed: false,
  nativeSpeech: false,
  nativeSpeechOnDevice: false,
  sherpa: false,
  nativeGoogleStt: true,
  playbackCapture: false,
  foregroundService: false,
  hardwareKeystore: false,
  sherpaAsrModelIds: [],
  apiLevel: 0,
};

export type FlagProbeDeps = {
  nativeSpeech?: Pick<NativeSpeechRecognizerPlugin, 'isAvailable'>;
  sherpa?: Pick<SherpaOnnxEnginePlugin, 'getInstalledModels'>;
  playback?: Pick<PlaybackCapturePlugin, 'isSupported'>;
  foreground?: Pick<ForegroundAudioServicePlugin, 'isRunning'>;
  secureStore?: Pick<SecureStorePlugin, 'isHardwareBacked'>;
};

/** Runs every probe independently; a probe that rejects leaves its flag `false`. */
export async function probeNativeFlags(deps: FlagProbeDeps = {}): Promise<Partial<NativeFlags>> {
  const speech = deps.nativeSpeech ?? NativeSpeechRecognizer;
  const sherpa = deps.sherpa ?? SherpaOnnxEngine;
  const playback = deps.playback ?? PlaybackCapture;
  const foreground = deps.foreground ?? ForegroundAudioService;
  const secureStore = deps.secureStore ?? SecureStore;
  const [s, sh, p, f, k] = await Promise.allSettled([
    speech.isAvailable(),
    sherpa.getInstalledModels(),
    playback.isSupported(),
    foreground.isRunning(),
    secureStore.isHardwareBacked(),
  ]);
  return {
    probed: true,
    nativeSpeech: s.status === 'fulfilled' && s.value.available,
    nativeSpeechOnDevice: s.status === 'fulfilled' && s.value.available && s.value.onDevice,
    apiLevel: s.status === 'fulfilled' ? s.value.apiLevel : p.status === 'fulfilled' ? p.value.apiLevel : 0,
    sherpa: sh.status === 'fulfilled',
    playbackCapture: p.status === 'fulfilled' && p.value.supported,
    foregroundService: f.status === 'fulfilled',
    hardwareKeystore: k.status === 'fulfilled' && k.value.hardwareBacked,
  };
}

let current: NativeFlags = INITIAL_NATIVE_FLAGS;
const listeners = new Set<() => void>();

/** Merges `patch` into the published flags. `extendRuntimeEnv` replaces `extra` wholesale, so the existing `extra` is carried over. */
export function publishNativeFlags(patch: Partial<NativeFlags>): NativeFlags {
  current = { ...current, ...patch };
  extendRuntimeEnv({ extra: { ...getRuntimeEnv().extra, ...current } });
  for (const cb of [...listeners]) cb();
  return current;
}

/** Stable snapshot (replaced on every publish) for `useSyncExternalStore`. */
export function currentNativeFlags(): NativeFlags {
  return current;
}

/** Notified after every `publishNativeFlags`; the env is already updated. Returns the unsubscribe function. */
export function subscribeNativeFlags(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

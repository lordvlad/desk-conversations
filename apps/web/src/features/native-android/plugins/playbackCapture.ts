import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/** AudioPlaybackCapture via MediaProjection (API 29+): 16 kHz mono PCM16 (Kotlin: plugins/PlaybackCapturePlugin). */
export interface PlaybackCapturePlugin {
  isSupported(): Promise<{ supported: boolean; apiLevel: number }>;
  /** system screen-capture consent; `{granted:false}` if the user declines */
  requestProjection(): Promise<{ granted: boolean }>;
  /** needs a granted projection; starts the mediaProjection foreground service itself */
  start(): Promise<{ sampleRate: 16000 }>;
  stop(): Promise<void>;
  /** 100 ms chunks */
  addListener(
    ev: 'audio',
    cb: (e: { pcm16Base64: string; /** absolute 16 kHz sample index of the first sample */ startSample: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(ev: 'ended', cb: (e: { reason: 'stopped' | 'revoked' | 'error'; message?: string }) => void): Promise<PluginListenerHandle>;
}

export const PlaybackCapture = registerPlugin<PlaybackCapturePlugin>('PlaybackCapture');

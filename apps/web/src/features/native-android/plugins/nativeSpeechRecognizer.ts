import { registerPlugin, type PermissionState, type PluginListenerHandle } from '@capacitor/core';

export type SpeechSupport = 'supported' | 'downloadable' | 'downloading' | 'unsupported' | 'unknown';

export type NativeSpeechErrorCode =
  | 'not-allowed'
  | 'service-not-allowed'
  | 'language-not-supported'
  | 'language-unavailable'
  | 'network'
  | 'busy'
  | 'no-recognizer'
  | 'unknown';

export type NativeSpeechStartOptions = {
  language: string;
  /** EXTRA_PREFER_OFFLINE */
  preferOffline: boolean;
  /** use createOnDeviceSpeechRecognizer (API 31+); fails with `language-unavailable` if no pack is installed */
  onDeviceOnly: boolean;
  /** mute the start/stop earcon around (re)starts */
  suppressBeep: boolean;
  /** contextual biasing strings (API 33+) */
  vocabulary?: string[];
};

/** Android `SpeechRecognizer` with continuous restart (Kotlin: plugins/NativeSpeechRecognizerPlugin). */
export interface NativeSpeechRecognizerPlugin {
  isAvailable(): Promise<{ available: boolean; onDevice: boolean; apiLevel: number }>;
  /** API 33+ `checkRecognitionSupport`; `unknown` below */
  checkSupport(o: { language: string }): Promise<{ onDevice: SpeechSupport; online: SpeechSupport }>;
  /** API 33+ `triggerModelDownload`; rejects with code `unsupported` below */
  downloadModel(o: { language: string }): Promise<void>;
  start(o: NativeSpeechStartOptions): Promise<void>;
  stop(): Promise<void>;
  openAppSettings(): Promise<void>;
  checkPermissions(): Promise<{ microphone: PermissionState }>;
  requestPermissions(): Promise<{ microphone: PermissionState }>;
  addListener(
    ev: 'result',
    cb: (e: { segKey: string; text: string; isFinal: boolean; confidence?: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(ev: 'status', cb: (e: { state: 'connecting' | 'live' | 'reconnecting' | 'closed' }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'error', cb: (e: { code: NativeSpeechErrorCode; message: string; fatal: boolean }) => void): Promise<PluginListenerHandle>;
}

export const NativeSpeechRecognizer = registerPlugin<NativeSpeechRecognizerPlugin>('NativeSpeechRecognizer');

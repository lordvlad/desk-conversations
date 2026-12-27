import type { PluginListenerHandle } from '@capacitor/core';
import { registerPlugin } from '@capacitor/core';

export interface GoogleSttStartOptions {
  /** OAuth access token (scope `cloud-platform`), minted in JS. Sent as `Authorization: Bearer`. */
  accessToken: string;
  projectId: string;
  /** `global` → `speech.googleapis.com`, otherwise `<location>-speech.googleapis.com`. */
  location: string;
  /** Recognizer id; `_` (or empty) is the implicit recognizer. */
  recognizer: string;
  languageCode: string;
  /** e.g. `long`, `chirp_2`, `chirp_3` (must be available in `location`). */
  model: string;
  sampleRateHertz: 16000;
}

export interface GoogleSttResultEvent {
  /** Several results of one response are joined with a space. */
  text: string;
  isFinal: boolean;
  /** 0..1, interim results only. */
  stability?: number;
  /** ms since the stream was started: end of the previously finalised text. */
  startMs?: number;
  /** ms since the stream was started: `result_end_offset`. */
  endMs?: number;
  speakerLabel?: string;
}

/**
 * Non-fatal messages: `stream-limit` (≈5 min service limit; the stream has ended, call `start` again),
 * `stream-closed` (server ended the stream; call `start` again), `audio-dropped` (network slower than realtime, the
 * oldest queued audio was discarded; the stream keeps running) and `<GRPC_CODE>: <description>` for transient
 * transport errors (the stream has ended; reconnect). Fatal (`UNAUTHENTICATED`, `PERMISSION_DENIED`,
 * `INVALID_ARGUMENT`, `NOT_FOUND`, …): do not retry without fixing credentials or configuration.
 */
export interface GoogleSttErrorEvent {
  message: string;
  fatal: boolean;
}

/**
 * Native gRPC `google.cloud.speech.v2.Speech/StreamingRecognize` (Kotlin: plugins/GoogleSttPlugin).
 * Rejection codes: `invalid-argument`, `already-started` (`start` while a stream is running), `not-started`
 * (`writeAudio` without a running stream), `start-failed`.
 */
export interface GoogleSttPlugin {
  /** Always `{ available: true }` natively. */
  isAvailable(): Promise<{ available: boolean }>;
  start(options: GoogleSttStartOptions): Promise<void>;
  /** 16 kHz mono PCM16 LE, base64. Any size; split into ≤15 KiB messages natively. */
  writeAudio(options: { pcm16Base64: string }): Promise<void>;
  /** Half-closes, waits (≤3 s) for the last results, then closes the channel. Resolves when the stream has ended. */
  stop(): Promise<void>;
  addListener(event: 'result', cb: (e: GoogleSttResultEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: 'error', cb: (e: GoogleSttErrorEvent) => void): Promise<PluginListenerHandle>;
}

export const GoogleStt = registerPlugin<GoogleSttPlugin>('GoogleStt');

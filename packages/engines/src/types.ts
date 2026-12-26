import type { AudioSourceHandle } from '@dc/audio';
import type { Credential, RuntimeEnv, Word } from '@dc/core';

/** §4 */
export type Capability = {
  streaming: boolean;
  interim: boolean;
  diarization: 'none' | 'streaming' | 'chunked';
  wordTimestamps: boolean;
  trackInput: boolean;
  maxConcurrentSessions: number;
  maxSessionMinutes?: number;
  auth: ('none' | 'apiKey' | 'oauth')[];
  backend: 'never' | 'tokenMint' | 'proxy';
  platforms: ('web' | 'android' | 'ios')[];
  offline: boolean;
  languages: string[] | 'dynamic';
};

/**
 * Minimal JSON-Schema subset that the generated settings form understands:
 * flat object with string / number / integer / boolean properties, optional `enum`, `title`,
 * `description`, `default`, `minimum`, `maximum`. `titleKey`/`descriptionKey` are optional i18n keys
 * (namespace-qualified, e.g. `engines:webspeech.config.processLocally`).
 */
export type JSONSchema = {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'integer' | 'boolean';
      title?: string;
      titleKey?: string;
      description?: string;
      descriptionKey?: string;
      enum?: (string | number)[];
      default?: string | number | boolean;
      minimum?: number;
      maximum?: number;
      /** render a password input and store via the credential vault instead of plain config */
      secret?: boolean;
    }
  >;
  required?: string[];
};

export type SttEvent =
  | { type: 'interim'; segKey: string; text: string; t0?: number; t1?: number; providerSpeaker?: string }
  | { type: 'final'; segKey: string; text: string; words?: Word[]; t0?: number; t1?: number; providerSpeaker?: string; confidence?: number }
  | { type: 'status'; state: 'connecting' | 'live' | 'reconnecting' | 'closed' }
  | { type: 'error'; fatal: boolean; message: string; /** stable code for i18n, e.g. 'not-allowed' */ code?: string };

export interface SttSession {
  events: AsyncIterable<SttEvent>;
  close(): Promise<void>;
}

export type OpenOptions = {
  source: AudioSourceHandle;
  language: string;
  vocabulary?: string[];
  credentials: Credential;
  signal: AbortSignal;
  /** engine-specific values validated against `configSchema` */
  config?: Record<string, unknown>;
};

export interface SttEngine {
  id: string;
  label: string;
  /** one-line "where does audio go" statement key for the engine card (i18n key in `engines`), e.g. `webspeech.privacy` */
  privacyKey?: string;
  /** `config` lets engines report e.g. offline=true only when `processLocally` is enabled */
  capabilities(env: RuntimeEnv, config?: Record<string, unknown>): Capability;
  /** explains why an engine can't run here (dimmed card); `undefined` = usable */
  unavailableReason?(env: RuntimeEnv): { code: string; message: string } | undefined;
  configSchema: JSONSchema;
  open(opts: OpenOptions): Promise<SttSession>;
}

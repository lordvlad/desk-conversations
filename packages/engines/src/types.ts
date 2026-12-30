import type { AudioSourceHandle } from '@dc/audio';
import type { Credential, RuntimeEnv, Word } from '@dc/core';

/** §4 */
export type Capability = {
  streaming: boolean;
  interim: boolean;
  diarization: 'none' | 'streaming' | 'chunked';
  wordTimestamps: boolean;
  trackInput: boolean;
  /** what `t0`/`t1` of events count from: the source's first sample (default) or the moment the session opened */
  timeBase?: 'source' | 'open';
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
  /**
   * Stops our own capture of a microphone source so the engine's recognizer is the only user of the device (the
   * source's level meter and PCM consumers go silent). Offered for mic sources only; used by Web Speech as a last resort.
   */
  releaseSource?: () => Promise<void>;
};

/** One input of the generic credential editor (engine card). `key: 'apiKey'` maps to `Credential.apiKey`, any other key to `Credential.extra[key]`. */
export type EngineCredentialField = {
  key: string;
  kind: 'secret' | 'text';
  /** namespace-qualified i18n keys, e.g. `deepgram:credentials.apiKey` */
  labelKey: string;
  descriptionKey?: string;
  placeholder?: string;
  required?: boolean;
};

/** Indicative list price (USD per audio minute and source). Shown on the card and multiplied by the source count for guests. */
export type EnginePricing = {
  perMinuteUsd: number;
  /** price-table model/variant the number belongs to (informational) */
  model?: string;
  /** vendor pricing page the number was read from */
  sourceUrl?: string;
  /** ISO date the number was checked against `sourceUrl` */
  asOf?: string;
  /** namespace-qualified i18n key explaining what the price covers (add-ons, tier) */
  noteKey?: string;
};

/** "Where audio goes" statement: namespace-qualified i18n key plus interpolation params (e.g. the endpoint host). */
export type EnginePrivacy = { key: string; params?: Record<string, string> };

export interface SttEngine {
  id: string;
  label: string;
  /** API-key style credentials the engine needs; the generic credential editor renders them (stored encrypted in the vault). */
  credentialFields?: EngineCredentialField[];
  /** `false` = for this config no stored key is used (e.g. Azure with Entra sign-in), so the card hides the key editor; default `true` */
  usesStoredKey?(config?: Record<string, unknown>): boolean;
  /** `true` = the engine card shows the 5 s loopback *Test* button (credentials + latency check against the real service). */
  loopbackTest?: boolean;
  /** price hint per audio minute and source for the current config; `undefined` = unknown/free */
  pricing?(config?: Record<string, unknown>): EnginePricing | undefined;
  /** where the audio goes for the current config (overrides the static `privacyKey`) */
  privacy?(config?: Record<string, unknown>): EnginePrivacy;
  /** one-line "where does audio go" statement key for the engine card (i18n key in `engines`), e.g. `webspeech.privacy` */
  privacyKey?: string;
  /** `config` lets engines report e.g. offline=true only when `processLocally` is enabled */
  capabilities(env: RuntimeEnv, config?: Record<string, unknown>): Capability;
  /** explains why an engine can't run here (dimmed card); `undefined` = usable */
  unavailableReason?(env: RuntimeEnv): { code: string; message: string } | undefined;
  configSchema: JSONSchema;
  open(opts: OpenOptions): Promise<SttSession>;
}

/**
 * The slice of `microsoft-cognitiveservices-speech-sdk` (1.53) the Azure adapter uses, as structural types, plus the
 * lazy loader. The adapter only ever sees {@link SpeechSdk}, so tests inject a fake module through
 * `createAzureEngine({ loadSdk })`, and importing `@dc/engines` never pulls the ~1 MB SDK into the main bundle:
 * `loadSpeechSdk()` is the only place that `import()`s it, which makes the bundler emit a separate chunk.
 */

/** 100-ns ticks since the start of the audio pushed to the recognizer. */
export type SdkResult = {
  text: string;
  /** 100-ns ticks */
  offset: number;
  /** 100-ns ticks */
  duration: number;
  /** `ConversationTranscriber` only: `Guest-1`, `Guest-2`, … or `Unknown` while the speaker isn't decided */
  speakerId?: string;
  /** raw service JSON; with word-level timestamps requested it is the *detailed* phrase (`NBest[0].Words`) */
  json?: string;
};

export type SdkRecognitionEvent = { result: SdkResult };

export type SdkCancellationEvent = {
  /** `CancellationReason.Error` | `EndOfStream` | … */
  reason: number;
  /** `CancellationErrorCode` */
  errorCode: number;
  errorDetails: string;
};

export interface SdkPushStream {
  /** PCM16 little-endian bytes (an exactly sized `ArrayBuffer`) */
  write(data: ArrayBuffer): void;
  close(): void;
}

export interface SdkAudioConfig {
  close(): void;
}

export interface SdkSpeechConfig {
  speechRecognitionLanguage: string;
  /** assigning a new value only affects connections made afterwards; use the recognizer's property for a live one */
  authorizationToken: string;
  setProperty(name: number | string, value: string): void;
  /** requests word-level timestamps and the detailed output format */
  requestWordLevelTimestamps(): void;
  close(): void;
}

/** `TokenCredential` of `@azure/core-auth`: the SDK calls it for every (re)connection. */
export type SdkTokenCredential = {
  getToken(scopes: string | string[]): Promise<{ token: string; expiresOnTimestamp: number } | null>;
};

type SdkRecognizerCommon = {
  sessionStopped?: (sender: unknown, e: unknown) => void;
  canceled?: (sender: unknown, e: SdkCancellationEvent) => void;
  /** effective for the *next* (re)connection and live updates of an Entra token */
  authorizationToken: string;
  close(cb?: () => void, err?: (e: string) => void): void;
};

export interface SdkSpeechRecognizer extends SdkRecognizerCommon {
  recognizing?: (sender: unknown, e: SdkRecognitionEvent) => void;
  recognized?: (sender: unknown, e: SdkRecognitionEvent) => void;
  startContinuousRecognitionAsync(cb?: () => void, err?: (e: string) => void): void;
  stopContinuousRecognitionAsync(cb?: () => void, err?: (e: string) => void): void;
}

export interface SdkConversationTranscriber extends SdkRecognizerCommon {
  transcribing?: (sender: unknown, e: SdkRecognitionEvent) => void;
  transcribed?: (sender: unknown, e: SdkRecognitionEvent) => void;
  startTranscribingAsync(cb?: () => void, err?: (e: string) => void): void;
  stopTranscribingAsync(cb?: () => void, err?: (e: string) => void): void;
}

export interface SpeechSdk {
  SpeechConfig: {
    fromSubscription(key: string, region: string): SdkSpeechConfig;
    fromEndpoint(endpoint: URL, auth?: string | SdkTokenCredential): SdkSpeechConfig;
  };
  AudioStreamFormat: { getWaveFormatPCM(samplesPerSecond: number, bitsPerSample: number, channels: number): unknown };
  AudioInputStream: { createPushStream(format?: unknown): SdkPushStream };
  AudioConfig: { fromStreamInput(stream: SdkPushStream): SdkAudioConfig };
  SpeechRecognizer: new (config: SdkSpeechConfig, audio: SdkAudioConfig) => SdkSpeechRecognizer;
  ConversationTranscriber: new (config: SdkSpeechConfig, audio: SdkAudioConfig) => SdkConversationTranscriber;
  PhraseListGrammar: { fromRecognizer(recognizer: SdkSpeechRecognizer | SdkConversationTranscriber): { addPhrases(phrases: string[]): void } };
  PropertyId: {
    SpeechServiceResponse_DiarizeIntermediateResults: number;
    Speech_SegmentationSilenceTimeoutMs: number;
  };
  CancellationReason: { Error: number; EndOfStream: number };
  CancellationErrorCode: {
    AuthenticationFailure: number;
    BadRequestParameters: number;
    TooManyRequests: number;
    ConnectionFailure: number;
    ServiceTimeout: number;
    ServiceError: number;
    RuntimeError: number;
    Forbidden: number;
  };
}

let sdkPromise: Promise<SpeechSdk> | undefined;

/**
 * Loads the real SDK once (a separate chunk). The package's `browser` field makes bundlers drop its Node-only
 * dependencies; in a browser the SDK uses the global `WebSocket` and carries the credentials in the URL query.
 * The cast is checked at runtime by the real-SDK protocol test (`azure.protocol.test.ts`).
 */
export function loadSpeechSdk(): Promise<SpeechSdk> {
  sdkPromise ??= import('microsoft-cognitiveservices-speech-sdk').then(
    (m) => m as unknown as SpeechSdk,
    (e: unknown) => {
      sdkPromise = undefined;
      throw e;
    },
  );
  return sdkPromise;
}

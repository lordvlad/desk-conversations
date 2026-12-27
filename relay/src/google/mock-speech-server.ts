import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'node:url';
import { PROTO_LOADER_OPTIONS } from './speech-client';
import type { GrpcStreamingResponse } from './protocol';

/** A decoded StreamingRecognizeRequest as seen by the mock server (same proto + loader options as the bridge). */
export type MockRequest = {
  recognizer?: string;
  streamingConfig?: {
    config?: {
      explicitDecodingConfig?: { encoding?: string; sampleRateHertz?: number; audioChannelCount?: number };
      languageCodes?: string[];
      model?: string;
      features?: { enableAutomaticPunctuation?: boolean; enableWordTimeOffsets?: boolean };
      adaptation?: { phraseSets?: { inlinePhraseSet?: { phrases?: { value?: string; boost?: number }[] } }[] };
    };
    streamingFeatures?: { interimResults?: boolean; enableVoiceActivityEvents?: boolean };
  };
  audio?: Buffer;
  streamingRequest?: 'streamingConfig' | 'audio';
};

export type MockCall = {
  metadata: grpc.Metadata;
  requests: MockRequest[];
  clientHalfClosed: boolean;
  cancelled: boolean;
  /** Reply with a response message. */
  respond(response: GrpcStreamingResponse): void;
  /** Finish the call with a status (OK => clean end). */
  finish(code: grpc.status, details?: string): void;
};

export type MockHandlers = {
  /** Called for every request, after it was recorded. `index` 0 is the config request. */
  onRequest?(call: MockCall, request: MockRequest, index: number): void;
  /** Called when the client half-closes. */
  onClientEnd?(call: MockCall): void;
};

export type MockSpeechServer = {
  port: number;
  calls: MockCall[];
  stop(): Promise<void>;
};

export async function startMockSpeechServer(handlers: MockHandlers = {}): Promise<MockSpeechServer> {
  const definition = protoLoader.loadSync(fileURLToPath(new URL('./speech_v2.proto', import.meta.url)), PROTO_LOADER_OPTIONS);
  // untyped GrpcObject; path defined by speech_v2.proto
  const pkg = grpc.loadPackageDefinition(definition) as unknown as {
    google: { cloud: { speech: { v2: { Speech: grpc.ServiceClientConstructor } } } };
  };
  const calls: MockCall[] = [];
  const server = new grpc.Server();
  server.addService(pkg.google.cloud.speech.v2.Speech.service, {
    streamingRecognize(stream: grpc.ServerDuplexStream<MockRequest, GrpcStreamingResponse>) {
      const mock: MockCall = {
        metadata: stream.metadata,
        requests: [],
        clientHalfClosed: false,
        cancelled: false,
        respond: (response) => void stream.write(response),
        finish: (code, details) => {
          if (code === grpc.status.OK) stream.end();
          else stream.emit('error', { code, details: details ?? 'mock error' });
        },
      };
      calls.push(mock);
      stream.on('cancelled', () => {
        mock.cancelled = true;
      });
      stream.on('data', (request: MockRequest) => {
        mock.requests.push(request);
        handlers.onRequest?.(mock, request, mock.requests.length - 1);
      });
      stream.on('end', () => {
        mock.clientHalfClosed = true;
        handlers.onClientEnd?.(mock);
      });
    },
  });
  const bound = Promise.withResolvers<number>();
  server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (err, boundPort) => (err ? bound.reject(err) : bound.resolve(boundPort)));
  const port = await bound.promise;
  return {
    port,
    calls,
    stop: () => {
      const done = Promise.withResolvers<void>();
      const force = setTimeout(() => {
        server.forceShutdown();
        done.resolve();
      }, 500);
      server.tryShutdown(() => {
        clearTimeout(force);
        done.resolve();
      });
      return done.promise;
    },
  };
}

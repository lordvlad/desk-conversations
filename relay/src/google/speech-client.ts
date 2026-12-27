import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { googleAddress } from './protocol';

/** Where and how to reach the Speech v2 service. The bearer token is NOT part of this: the bridge attaches it per call. */
export type GoogleTarget = {
  address: string;
  credentials: grpc.ChannelCredentials;
  options?: grpc.ChannelOptions;
};

/** Production target: TLS to `speech.googleapis.com` (global) or `{location}-speech.googleapis.com`. */
export function defaultTarget(location: string): GoogleTarget {
  return {
    address: googleAddress(location),
    credentials: grpc.credentials.createSsl(),
    // Keep long-lived idle-ish streams (silence in a room) from being reaped by middleboxes.
    options: { 'grpc.keepalive_time_ms': 30_000, 'grpc.keepalive_timeout_ms': 10_000, 'grpc.keepalive_permit_without_calls': 1 },
  };
}

/**
 * Decoding options: camelCase fields, 64-bit ints and enums as strings, no implicit defaults (so absent
 * fields stay absent and the mapping can tell "not sent" from zero), oneofs get a virtual discriminator field.
 */
export const PROTO_LOADER_OPTIONS: protoLoader.Options = {
  keepCase: false,
  longs: String,
  enums: String,
  defaults: false,
  oneofs: true,
};

type SpeechPackage = { google: { cloud: { speech: { v2: { Speech: grpc.ServiceClientConstructor } } } } };

let cached: grpc.ServiceClientConstructor | undefined;

/** The `google.cloud.speech.v2.Speech` client constructor (proto loaded once, lazily). */
export function loadSpeechService(): grpc.ServiceClientConstructor {
  if (cached) return cached;
  const definition = protoLoader.loadSync(fileURLToPath(new URL('./speech_v2.proto', import.meta.url)), PROTO_LOADER_OPTIONS);
  // loadPackageDefinition returns an untyped GrpcObject; speech_v2.proto defines exactly this service path.
  const typed = grpc.loadPackageDefinition(definition) as unknown as SpeechPackage;
  cached = typed.google.cloud.speech.v2.Speech;
  return cached;
}

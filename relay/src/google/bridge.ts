import * as grpc from '@grpc/grpc-js';
import { AudioQueue } from './audio-queue';
import {
  MAX_AUDIO_CHUNK_BYTES,
  buildConfigRequest,
  isStopMessage,
  mapGrpcError,
  mapResponse,
  parseStartMessage,
  type ErrorMessage,
  type GrpcStreamingRequest,
  type GrpcStreamingResponse,
  type StartMessage,
} from './protocol';
import { defaultTarget, loadSpeechService, type GoogleTarget } from './speech-client';

export type { GoogleTarget } from './speech-client';

/** The slice of a WebSocket the bridge needs. Hono's `WSContext` satisfies it structurally. */
export type GoogleProxyTransport = {
  /** Send one text frame (JSON). */
  send(text: string): void;
  close(code?: number, reason?: string): void;
};

/** Data of an incoming WebSocket message (Hono `WSMessageReceive` plus typed-array views). */
export type GoogleProxyMessage = string | ArrayBufferLike | ArrayBufferView | Blob;

export type GoogleProxyOptions = {
  /**
   * Where to connect for a `start.location`. Production default: TLS to `[{location}-]speech.googleapis.com:443`.
   * The `authorization: Bearer <accessToken>` header is ALWAYS attached by the bridge as per-call metadata, so
   * tests can point this at an insecure local server and still exercise the same header path.
   */
  target?: (location: string) => GoogleTarget;
  /** Max wait for the first (`start`) frame. Default 10 000 ms. */
  startTimeoutMs?: number;
  /** Max wait for final results after `stop`. Default 5 000 ms. */
  drainTimeoutMs?: number;
};

export type GoogleProxySession = {
  /** Feed every WebSocket message (text or binary) here, in order. */
  onMessage(data: GoogleProxyMessage): void;
  /** Call once when the WebSocket closed (for any reason). Cancels the upstream call. */
  onClose(): void;
};

type StreamingCall = grpc.ClientDuplexStream<GrpcStreamingRequest, GrpcStreamingResponse>;
type SpeechClient = grpc.Client & { streamingRecognize(metadata: grpc.Metadata): StreamingCall };

type Phase = 'awaiting-start' | 'streaming' | 'draining' | 'closed';

/** At most this much audio waits for a non-writable gRPC stream; older audio is dropped first. */
const MAX_BUFFERED_SECONDS = 2;
/** After the gRPC status arrives, how long to wait for trailing `data` events to flush before settling. */
const SETTLE_FALLBACK_MS = 250;

export function createGoogleProxySession(transport: GoogleProxyTransport, opts: GoogleProxyOptions = {}): GoogleProxySession {
  const targetFor = opts.target ?? defaultTarget;
  const startTimeoutMs = opts.startTimeoutMs ?? 10_000;
  const drainTimeoutMs = opts.drainTimeoutMs ?? 5_000;

  let phase: Phase = 'awaiting-start';
  let client: SpeechClient | undefined;
  let call: StreamingCall | undefined;
  let queue: AudioQueue | undefined;
  let secrets: string[] = [];
  let waitingForDrain = false;
  let halfClosed = false;
  let status: grpc.StatusObject | undefined;
  let statusSettled = false;
  let startTimer: NodeJS.Timeout | undefined = setTimeout(() => {
    startTimer = undefined;
    fail({ type: 'error', code: 'bad-start', message: 'timed out waiting for the start message', fatal: true }, 1008);
  }, startTimeoutMs);
  let drainTimer: NodeJS.Timeout | undefined;
  /** Serializes Blob frames (async) with everything after them; stays undefined in the normal (sync) case. */
  let tail: Promise<void> | undefined;

  const sendJson = (msg: object): void => {
    try {
      transport.send(JSON.stringify(msg));
    } catch {
      // transport already gone; onClose() will follow
    }
  };

  /** Tear everything down exactly once and close the WebSocket. */
  const finish = (code: number, reason: string): void => {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(startTimer);
    clearTimeout(drainTimer);
    call?.cancel();
    client?.close();
    call = undefined;
    client = undefined;
    queue = undefined;
    secrets = [];
    try {
      transport.close(code, reason);
    } catch {
      // already closed
    }
  };

  const fail = (error: ErrorMessage, closeCode: number): void => {
    if (phase === 'closed') return;
    sendJson(error);
    finish(closeCode, error.code);
  };

  /** Write queued audio while the stream accepts it; half-close once everything is flushed after `stop`. */
  const pump = (): void => {
    if (!call || !queue || waitingForDrain || phase === 'closed') return;
    for (let chunk = queue.take(); chunk; chunk = queue.take()) {
      if (!call.write({ audio: chunk })) {
        waitingForDrain = true;
        call.once('drain', () => {
          waitingForDrain = false;
          pump();
        });
        return;
      }
    }
    if (phase === 'draining' && !halfClosed) {
      halfClosed = true;
      call.end();
    }
  };

  const endAudio = (): void => {
    if (phase !== 'streaming') return;
    phase = 'draining';
    drainTimer = setTimeout(() => finish(1000, 'stop-timeout'), drainTimeoutMs);
    pump();
  };

  const onTerminalStatus = (s: grpc.StatusObject): void => {
    if (phase === 'closed') return;
    if (s.code === grpc.status.OK) {
      if (phase === 'draining') {
        finish(1000, 'done');
      } else {
        fail({ type: 'error', code: 'stream-ended', message: 'the speech service ended the stream', fatal: false }, 1011);
      }
      return;
    }
    const error = mapGrpcError(s, secrets);
    fail(error, error.fatal ? 1008 : 1011);
  };

  /** Run the terminal handling after the response stream has delivered every buffered `data` event. */
  const settleStatus = (): void => {
    if (statusSettled || !status) return;
    statusSettled = true;
    onTerminalStatus(status);
  };

  const begin = (start: StartMessage): void => {
    let target: GoogleTarget;
    try {
      target = targetFor(start.location);
      const Speech = loadSpeechService();
      // The generated constructor is untyped; speech_v2.proto defines the StreamingRecognize method used below.
      const speechClient = new Speech(target.address, target.credentials, target.options) as unknown as SpeechClient;
      client = speechClient;
      const metadata = new grpc.Metadata();
      metadata.set('authorization', `Bearer ${start.accessToken}`);
      call = speechClient.streamingRecognize(metadata);
    } catch {
      client?.close();
      client = undefined;
      fail({ type: 'error', code: 'upstream-unavailable', message: 'could not open the upstream stream', fatal: false }, 1011);
      return;
    }
    secrets = [start.accessToken];
    queue = new AudioQueue(start.sampleRateHertz * 2 * MAX_BUFFERED_SECONDS, MAX_AUDIO_CHUNK_BYTES);
    phase = 'streaming';

    const stream = call;
    stream.on('data', (response: GrpcStreamingResponse) => {
      if (phase === 'closed') return;
      for (const msg of mapResponse(response)) sendJson(msg);
    });
    // Errors are reported through the terminal 'status' event; the listener only prevents an unhandled 'error'.
    stream.on('error', () => undefined);
    stream.on('status', (s: grpc.StatusObject) => {
      status = s;
      if (stream.readableEnded) {
        settleStatus();
        return;
      }
      stream.once('end', settleStatus);
      setTimeout(settleStatus, SETTLE_FALLBACK_MS);
    });

    stream.write(buildConfigRequest(start), (err?: Error | null) => {
      if (err || phase === 'closed') return;
      sendJson({ type: 'ready' });
    });
    pump();
  };

  const handle = (data: string | ArrayBufferLike | ArrayBufferView): void => {
    switch (phase) {
      case 'awaiting-start': {
        clearTimeout(startTimer);
        startTimer = undefined;
        if (typeof data !== 'string') {
          fail({ type: 'error', code: 'bad-start', message: 'first frame must be a JSON text frame', fatal: true }, 1008);
          return;
        }
        const parsed = parseStartMessage(data);
        if (!parsed.ok) {
          fail({ type: 'error', code: 'bad-start', message: parsed.message, fatal: true }, 1008);
          return;
        }
        begin(parsed.start);
        return;
      }
      case 'streaming': {
        if (typeof data === 'string') {
          if (isStopMessage(data)) endAudio();
          return;
        }
        queue?.push(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
        pump();
        return;
      }
      default:
        return;
    }
  };

  return {
    onMessage(data) {
      if (data instanceof Blob || tail) {
        tail = (tail ?? Promise.resolve()).then(async () => handle(data instanceof Blob ? await data.arrayBuffer() : data));
        return;
      }
      handle(data);
    },
    onClose() {
      // The browser is gone: nobody can receive further results, so cancel the upstream call right away.
      finish(1000, 'client-closed');
    },
  };
}

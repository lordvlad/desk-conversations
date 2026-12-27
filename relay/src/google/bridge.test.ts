import * as grpc from '@grpc/grpc-js';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createGoogleProxySession, type GoogleProxyOptions, type GoogleProxySession, type GoogleProxyTransport } from './bridge';
import { startMockSpeechServer, type MockHandlers, type MockSpeechServer } from './mock-speech-server';
import { MAX_AUDIO_CHUNK_BYTES, PHRASE_BOOST } from './protocol';

const TOKEN = 'ya29.TEST-SECRET-TOKEN';

class TestTransport implements GoogleProxyTransport {
  frames: Record<string, unknown>[] = [];
  closed: { code?: number; reason?: string } | undefined;
  send(text: string): void {
    this.frames.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }
}

// Real sockets and a real gRPC stack are involved, so these tests poll for the observable condition (with a
// deadline) instead of sleeping a guessed duration; fake timers cannot drive network I/O.
async function until(cond: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timeout waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const startFrame = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'start',
    accessToken: TOKEN,
    projectId: 'proj-1',
    location: 'us',
    recognizer: '_',
    languageCodes: ['en-US', 'de-DE'],
    model: 'chirp_2',
    sampleRateHertz: 16000,
    interimResults: true,
    phrases: ['Hono', 'gRPC'],
    ...over,
  });

let server: MockSpeechServer;
let session: GoogleProxySession;
let transport: TestTransport;
const addresses: string[] = [];

async function setup(handlers: MockHandlers = {}, opts: GoogleProxyOptions = {}): Promise<void> {
  server = await startMockSpeechServer(handlers);
  transport = new TestTransport();
  session = createGoogleProxySession(transport, {
    target: (location) => {
      addresses.push(location);
      return { address: `127.0.0.1:${server.port}`, credentials: grpc.credentials.createInsecure() };
    },
    drainTimeoutMs: 300,
    ...opts,
  });
}

beforeEach(() => {
  addresses.length = 0;
});

afterEach(async () => {
  session?.onClose();
  await server?.stop();
});

describe('createGoogleProxySession', () => {
  test('full flow: ready, config request, audio chunking, results in order, stop half-close, close 1000', async () => {
    await setup({
      onRequest(call, _request, index) {
        if (index === 0) return;
        // answer after the first audio request: interim, then a final with words
        if (index === 1) {
          call.respond({ results: [{ alternatives: [{ transcript: 'hello wor' }], isFinal: false, stability: 0.9, resultEndOffset: { seconds: '1', nanos: 500_000_000 } }] });
        }
      },
      onClientEnd(call) {
        call.respond({
          results: [
            {
              alternatives: [
                {
                  transcript: 'Hello world.',
                  words: [
                    { word: 'Hello', startOffset: { seconds: '0', nanos: 120_000_000 }, endOffset: { nanos: 600_000_000 }, speakerLabel: '1' },
                    { word: 'world.', startOffset: { nanos: 700_000_000 }, endOffset: { seconds: '1', nanos: 300_000_000 }, speakerLabel: '1' },
                  ],
                },
              ],
              isFinal: true,
              resultEndOffset: { seconds: '1', nanos: 300_000_000 },
              languageCode: 'en-us',
            },
          ],
        });
        call.finish(grpc.status.OK);
      },
    });

    session.onMessage(startFrame());
    await until(() => transport.frames.length >= 1, 'ready');
    expect(transport.frames[0]).toEqual({ type: 'ready' });
    expect(addresses).toEqual(['us']);

    await until(() => (server.calls[0]?.requests.length ?? 0) > 0, 'config request');
    const call = server.calls[0]!;
    // First request: recognizer path + full config.
    expect(call.requests[0]).toMatchObject({
      recognizer: 'projects/proj-1/locations/us/recognizers/_',
      streamingConfig: {
        config: {
          explicitDecodingConfig: { encoding: 'LINEAR16', sampleRateHertz: 16000, audioChannelCount: 1 },
          languageCodes: ['en-US', 'de-DE'],
          model: 'chirp_2',
          features: { enableAutomaticPunctuation: true, enableWordTimeOffsets: true },
          adaptation: { phraseSets: [{ inlinePhraseSet: { phrases: [{ value: 'Hono', boost: PHRASE_BOOST }, { value: 'gRPC', boost: PHRASE_BOOST }] } }] },
        },
        streamingFeatures: { interimResults: true },
      },
    });
    expect(call.requests[0]?.audio).toBeUndefined();
    // The bearer header is attached by the bridge as call metadata.
    expect(call.metadata.get('authorization')).toEqual([`Bearer ${TOKEN}`]);

    // 2 x 40 000 bytes + a small frame: split into <= 15 000 byte requests, concatenation preserved.
    const sent: Uint8Array[] = [];
    for (const n of [40_000, 40_000, 640]) {
      const frame = new Uint8Array(n).map((_, i) => (i * 7 + n) & 0xff);
      sent.push(frame);
      session.onMessage(frame);
    }
    await until(() => call.requests.length > 1, 'audio requests');
    await until(() => transport.frames.some((f) => f.type === 'result'), 'interim result');

    session.onMessage(JSON.stringify({ type: 'stop' }));
    await until(() => transport.closed !== undefined, 'close');

    expect(transport.closed).toEqual({ code: 1000, reason: 'done' });
    expect(call.clientHalfClosed).toBe(true);

    const audio = call.requests.slice(1).map((r) => r.audio);
    for (const a of audio) {
      expect(a).toBeDefined();
      expect(a!.length).toBeLessThanOrEqual(MAX_AUDIO_CHUNK_BYTES);
    }
    const total = Buffer.concat(audio as Buffer[]);
    expect(total.equals(Buffer.concat(sent))).toBe(true);

    expect(transport.frames).toEqual([
      { type: 'ready' },
      { type: 'result', text: 'hello wor', isFinal: false, stability: 0.9, endMs: 1500 },
      { type: 'result', text: 'Hello world.', isFinal: true, startMs: 120, endMs: 1300, speakerLabel: '1', languageCode: 'en-us' },
    ]);
  });

  test('interimResults=false and global location are forwarded', async () => {
    await setup();
    session.onMessage(startFrame({ interimResults: false, location: 'global', phrases: undefined }));
    await until(() => (server.calls[0]?.requests.length ?? 0) > 0, 'config request');
    const first = server.calls[0]!.requests[0]!;
    expect(first.streamingConfig?.streamingFeatures?.interimResults).toBeFalsy();
    expect(first.streamingConfig?.config?.adaptation).toBeUndefined();
    expect(first.recognizer).toBe('projects/proj-1/locations/global/recognizers/_');
    expect(addresses).toEqual(['global']);
  });

  test.each([
    [grpc.status.UNAUTHENTICATED, 'unauthenticated', true, 1008],
    [grpc.status.PERMISSION_DENIED, 'permission-denied', true, 1008],
    [grpc.status.INVALID_ARGUMENT, 'invalid-argument', true, 1008],
    [grpc.status.NOT_FOUND, 'not-found', true, 1008],
    [grpc.status.UNAVAILABLE, 'unavailable', false, 1011],
    [grpc.status.RESOURCE_EXHAUSTED, 'resource-exhausted', false, 1011],
  ])('gRPC status %d -> error frame %s (fatal=%s) then close %d, token never leaked', async (code, expectedCode, fatal, closeCode) => {
    await setup({
      onRequest(call, _req, index) {
        if (index === 0) call.finish(code, `upstream refused ${TOKEN}`);
      },
    });
    session.onMessage(startFrame());
    await until(() => transport.closed !== undefined, 'close');
    const errors = transport.frames.filter((f) => f.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual({ type: 'error', message: 'upstream refused [redacted]', code: expectedCode, fatal });
    expect(transport.closed?.code).toBe(closeCode);
    expect(JSON.stringify(transport.frames)).not.toContain(TOKEN);
    // nothing but (optionally) `ready` precedes the error
    expect(transport.frames.filter((f) => f.type !== 'error' && f.type !== 'ready')).toEqual([]);
  });

  test('results delivered before a later error keep their order', async () => {
    await setup({
      onRequest(call, _req, index) {
        if (index === 0) {
          call.respond({ results: [{ alternatives: [{ transcript: 'partial' }] }] });
          call.finish(grpc.status.UNAVAILABLE, 'gone');
        }
      },
    });
    session.onMessage(startFrame());
    await until(() => transport.closed !== undefined, 'close');
    const kinds = transport.frames.map((f) => f.type);
    expect(kinds.filter((k) => k !== 'ready')).toEqual(['result', 'error']);
  });

  test('stream ended by the service while the client is still sending -> stream-ended, 1011', async () => {
    await setup({
      onRequest(call, _req, index) {
        if (index === 1) call.finish(grpc.status.OK);
      },
    });
    session.onMessage(startFrame());
    await until(() => transport.frames.some((f) => f.type === 'ready'), 'ready');
    session.onMessage(new Uint8Array(640));
    await until(() => transport.closed !== undefined, 'close');
    expect(transport.frames.at(-1)).toEqual({ type: 'error', message: 'the speech service ended the stream', code: 'stream-ended', fatal: false });
    expect(transport.closed?.code).toBe(1011);
  });

  test('abrupt client close cancels the gRPC call', async () => {
    await setup();
    session.onMessage(startFrame());
    await until(() => transport.frames.some((f) => f.type === 'ready'), 'ready');
    session.onMessage(new Uint8Array(640));
    await until(() => (server.calls[0]?.requests.length ?? 0) > 1, 'audio');
    session.onClose();
    await until(() => server.calls[0]?.cancelled === true, 'cancelled call');
  });

  test('stop with no answer from the service closes 1000 after the drain cap and cancels the call', async () => {
    await setup();
    session.onMessage(startFrame());
    await until(() => transport.frames.some((f) => f.type === 'ready'), 'ready');
    session.onMessage(JSON.stringify({ type: 'stop' }));
    await until(() => server.calls[0]?.clientHalfClosed === true, 'half-close');
    expect(transport.closed).toBeUndefined();
    await until(() => transport.closed !== undefined, 'drain timeout');
    expect(transport.closed).toEqual({ code: 1000, reason: 'stop-timeout' });
    await until(() => server.calls[0]?.cancelled === true, 'cancelled call');
  });

  test('final results arriving after stop are still delivered before close', async () => {
    await setup({
      onClientEnd(call) {
        setTimeout(() => {
          call.respond({ results: [{ alternatives: [{ transcript: 'late final' }], isFinal: true }] });
          call.finish(grpc.status.OK);
        }, 50);
      },
    });
    session.onMessage(startFrame());
    await until(() => transport.frames.some((f) => f.type === 'ready'), 'ready');
    session.onMessage(JSON.stringify({ type: 'stop' }));
    await until(() => transport.closed !== undefined, 'close');
    expect(transport.frames.at(-1)).toEqual({ type: 'result', text: 'late final', isFinal: true });
    expect(transport.closed).toEqual({ code: 1000, reason: 'done' });
  });

  test('unknown text frames after start are ignored', async () => {
    await setup();
    session.onMessage(startFrame());
    await until(() => transport.frames.some((f) => f.type === 'ready'), 'ready');
    session.onMessage('{"type":"ping"}');
    session.onMessage('garbage');
    session.onMessage(startFrame()); // a second start is ignored too
    await new Promise((r) => setTimeout(r, 50));
    expect(transport.closed).toBeUndefined();
    expect(server.calls).toHaveLength(1);
  });

  test.each([
    ['not JSON', 'hello'],
    ['wrong type', JSON.stringify({ type: 'stop' })],
    ['missing fields', JSON.stringify({ type: 'start' })],
    ['binary first frame', new Uint8Array([1, 2, 3])],
    ['host injection', startFrame({ location: 'evil.example.com#' })],
  ])('bad first frame (%s) -> bad-start error, close 1008, no upstream call', async (_name, frame) => {
    await setup();
    session.onMessage(frame);
    await until(() => transport.closed !== undefined, 'close');
    expect(transport.frames).toHaveLength(1);
    expect(transport.frames[0]).toMatchObject({ type: 'error', code: 'bad-start', fatal: true });
    expect(transport.closed?.code).toBe(1008);
    expect(server.calls).toHaveLength(0);
    expect(addresses).toEqual([]);
  });

  test('no start message within the timeout -> bad-start, 1008', async () => {
    await setup({}, { startTimeoutMs: 50 });
    await until(() => transport.closed !== undefined, 'start timeout');
    expect(transport.frames[0]).toMatchObject({ type: 'error', code: 'bad-start', fatal: true });
    expect(transport.closed?.code).toBe(1008);
  });

  test('upstream connection failure surfaces as a non-fatal error and 1011', async () => {
    await setup();
    await server.stop();
    session.onMessage(startFrame());
    await until(() => transport.closed !== undefined, 'close', 8000);
    const error = transport.frames.find((f) => f.type === 'error');
    expect(error).toMatchObject({ code: 'unavailable', fatal: false });
    expect(transport.closed?.code).toBe(1011);
  });
});

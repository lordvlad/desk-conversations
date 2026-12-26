import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { detectRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { ConnectionClock } from '../cloud/pcm';
import { FakeSource, openEngine, until } from '../cloud/testing';
import { createGoogleEngine, GoogleResultMapper, parseProxyFrame, setGoogleTokenProvider, type GoogleSttPlugin } from './index';
import { buildGoogleAuthUrl, GOOGLE_SCOPE, parseGoogleAuthFragment } from './oauth';

describe('GoogleResultMapper', () => {
  test('interims share the open segment, a final closes it; times land on the source timeline', () => {
    const clock = new ConnectionClock();
    clock.mark(16000);
    const m = new GoogleResultMapper(clock);
    expect(m.map({ text: 'hello', isFinal: false, startMs: 0, endMs: 400 })).toEqual([{ type: 'interim', segKey: 'r0', text: 'hello', t0: 1000, t1: 1400 }]);
    expect(m.map({ text: 'Hello world.', isFinal: true, endMs: 900, speakerLabel: '1' })).toEqual([
      { type: 'final', segKey: 'r0', text: 'Hello world.', t1: 1900, providerSpeaker: '1' },
    ]);
    expect(m.map({ text: 'next', isFinal: false })[0]).toMatchObject({ segKey: 'r1' });
    expect(m.map({ text: '   ', isFinal: true })).toEqual([]);
  });
});

describe('proxy frames', () => {
  test('parse ready/result/error and ignore junk', () => {
    expect(parseProxyFrame('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parseProxyFrame('{"type":"result","text":"hi","isFinal":true,"stability":0.9,"startMs":1,"endMs":2}')).toEqual({
      type: 'result', text: 'hi', isFinal: true, stability: 0.9, startMs: 1, endMs: 2,
    });
    expect(parseProxyFrame('{"type":"error","message":"nope","code":"unauthenticated","fatal":true}')).toEqual({ type: 'error', message: 'nope', code: 'unauthenticated', fatal: true });
    expect(parseProxyFrame('{"type":"weird"}')).toBeUndefined();
    expect(parseProxyFrame('x')).toBeUndefined();
  });
});

describe('Google OAuth redirect flow', () => {
  test('authorization URL requests a cloud-platform token for the app URL', () => {
    const u = new URL(buildGoogleAuthUrl({ clientId: 'cid.apps.googleusercontent.com', redirectUri: 'https://lordvlad.github.io/desk-conversations/', state: 'abc' }));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: 'cid.apps.googleusercontent.com', redirect_uri: 'https://lordvlad.github.io/desk-conversations/', response_type: 'token', scope: GOOGLE_SCOPE, state: 'abc',
    });
  });

  test('parses the fragment only for the matching state', () => {
    const hash = `#access_token=ya29.x&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(GOOGLE_SCOPE)}&state=abc`;
    expect(parseGoogleAuthFragment(hash, 'abc', 1_000)).toEqual({ kind: 'token', token: { accessToken: 'ya29.x', expiresAt: 1_000 + 3_599_000 } });
    expect(parseGoogleAuthFragment(hash, 'other')).toBeUndefined();
    expect(parseGoogleAuthFragment('#/settings/engines', 'abc')).toBeUndefined();
    expect(parseGoogleAuthFragment('#error=access_denied&state=abc', 'abc')).toEqual({ kind: 'error', error: 'access_denied' });
    expect(parseGoogleAuthFragment('#access_token=t&scope=email&state=abc', 'abc')).toEqual({ kind: 'error', error: 'scope-not-granted' });
  });
});

type Mock = {
  port: number;
  starts: Record<string, unknown>[];
  audio: number[];
  texts: unknown[];
  sockets: { send(d: string): void; close(code?: number): void }[];
  mode: 'ok' | 'unauthenticated';
  stop(): void;
};

function startProxy(): Mock {
  const m: Mock = { port: 0, starts: [], audio: [], texts: [], sockets: [], mode: 'ok', stop: () => {} };
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      return new URL(req.url).pathname === '/proxy/google' && srv.upgrade(req) ? undefined : new Response('nope', { status: 404 });
    },
    websocket: {
      open(ws) {
        m.sockets.push(ws);
      },
      message(ws, data) {
        if (typeof data !== 'string') return void m.audio.push(data.byteLength);
        const msg = JSON.parse(data) as { type: string };
        m.texts.push(msg);
        if (msg.type === 'start') {
          m.starts.push(msg);
          if (m.mode === 'unauthenticated') {
            ws.send(JSON.stringify({ type: 'error', message: 'token expired', code: 'unauthenticated', fatal: true }));
            ws.close(1008);
          } else ws.send(JSON.stringify({ type: 'ready' }));
        } else if (msg.type === 'stop') ws.close(1000, 'done');
      },
    },
  });
  m.port = server.port!;
  m.stop = () => void server.stop(true);
  return m;
}

describe('Google engine over the relay proxy', () => {
  let mock: Mock;
  beforeEach(() => {
    mock = startProxy();
  });
  afterEach(() => {
    mock.stop();
    setGoogleTokenProvider(undefined);
  });

  const engine = () => createGoogleEngine({ relayUrl: () => `http://127.0.0.1:${mock.port}`, env: () => detectRuntimeEnv({}) });
  const cfg = { projectId: 'my-proj', location: 'us', model: 'chirp_3' };
  const creds = { kind: 'oauth' as const, accessToken: 'ya29.token', expiresAt: Date.now() + 3_600_000 };

  test('sends the start frame (token in the frame, not the URL), streams PCM16, maps results, stops with a stop frame', async () => {
    const source = new FakeSource();
    const { session, events, done } = await openEngine(engine(), source, { credentials: creds, config: cfg, language: 'de-DE', vocabulary: ['Anna'] });
    await until(() => mock.sockets.length === 1);
    expect(mock.starts[0]).toEqual({
      type: 'start', accessToken: 'ya29.token', projectId: 'my-proj', location: 'us', recognizer: '_', languageCodes: ['de-DE'],
      model: 'chirp_3', sampleRateHertz: 16000, interimResults: true, phrases: ['Anna'],
    });
    source.feed(200);
    await until(() => mock.audio.length >= 2);
    expect(mock.audio[0]).toBe(3200);
    mock.sockets[0]!.send(JSON.stringify({ type: 'result', text: 'hallo', isFinal: false, stability: 0.5 }));
    mock.sockets[0]!.send(JSON.stringify({ type: 'result', text: 'Hallo Welt.', isFinal: true, startMs: 0, endMs: 900 }));
    await until(() => events.some((e) => e.type === 'final'));
    expect(events.filter((e) => e.type === 'interim' || e.type === 'final').map((e) => [e.type, (e as { segKey: string }).segKey])).toEqual([
      ['interim', 'g0:r0'],
      ['final', 'g0:r0'],
    ]);
    await session.close();
    await done;
    expect(mock.texts).toContainEqual({ type: 'stop' });
  });

  test('a fatal proxy error (expired token) ends the session with that code', async () => {
    mock.mode = 'unauthenticated';
    const { events, done } = await openEngine(engine(), new FakeSource(), { credentials: creds, config: cfg });
    await done;
    expect(events.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'unauthenticated' });
  });

  test('refreshes an expired token through the installed provider; without one it asks for a new sign-in', async () => {
    const expired = { kind: 'oauth' as const, accessToken: 'old', expiresAt: Date.now() - 1000 };
    await expect(openEngine(engine(), new FakeSource(), { credentials: expired, config: cfg })).resolves.toBeDefined();
    // no provider: the connect attempt fails fatally
    const noProvider = await openEngine(engine(), new FakeSource(), { credentials: expired, config: cfg });
    await noProvider.done;
    expect(noProvider.events.find((e) => e.type === 'error')).toMatchObject({ fatal: true, code: 'auth-expired' });

    setGoogleTokenProvider(async () => ({ accessToken: 'fresh', expiresAt: Date.now() + 3_600_000 }));
    const ok = await openEngine(engine(), new FakeSource(), { credentials: expired, config: cfg });
    await until(() => mock.starts.length === 1);
    expect(mock.starts[0]!.accessToken).toBe('fresh');
    ok.abort.abort();
    await ok.done;
  });

  test('fails fast without project id or without relay in the browser', async () => {
    await expect(openEngine(engine(), new FakeSource(), { credentials: creds, config: {} })).rejects.toMatchObject({ code: 'missing-project', fatal: true });
    const noRelay = createGoogleEngine({ relayUrl: () => undefined, env: () => detectRuntimeEnv({}) });
    await expect(openEngine(noRelay, new FakeSource(), { credentials: creds, config: cfg })).rejects.toMatchObject({ code: 'relay-required', fatal: true });
  });

  test('capabilities: relay proxy on the web (5 min streams), single native stream in the app', () => {
    const web = engine().capabilities(detectRuntimeEnv({}));
    expect(web).toMatchObject({ backend: 'proxy', auth: ['oauth'], maxSessionMinutes: 4.75 });
    const env: RuntimeEnv = { ...detectRuntimeEnv({}), isNative: true, platform: 'android', extra: { nativeGoogleStt: true } };
    const app = engine().capabilities(env);
    expect(app.maxConcurrentSessions).toBe(1);
    expect(app.maxSessionMinutes).toBeUndefined();
  });
});

describe('Google engine through the native plugin', () => {
  test('uses the GoogleStt plugin when the app announces it, base64 PCM16, results mapped, non-fatal error → reconnect', async () => {
    const calls: string[] = [];
    const written: string[] = [];
    let onResult: (r: { text: string; isFinal: boolean }) => void = () => {};
    let onError: (e: { message: string; fatal: boolean }) => void = () => {};
    let starts = 0;
    const plugin: GoogleSttPlugin = {
      async start(opts) {
        starts++;
        calls.push(`start:${opts.languageCode}:${opts.model}:${opts.projectId}:${opts.accessToken}`);
      },
      async writeAudio({ pcm16Base64 }) {
        written.push(pcm16Base64);
      },
      async stop() {
        calls.push('stop');
      },
      addListener: (async (event: string, cb: never) => {
        if (event === 'result') onResult = cb;
        else onError = cb;
        return { remove: async () => undefined };
      }) as GoogleSttPlugin['addListener'],
    };
    const env: RuntimeEnv = { ...detectRuntimeEnv({}), isNative: true, platform: 'android', extra: { nativeGoogleStt: true } };
    const engine = createGoogleEngine({ env: () => env, nativePlugin: () => plugin });
    const source = new FakeSource();
    const { session, events, done } = await openEngine(engine, source, {
      credentials: { kind: 'oauth', accessToken: 'tok', expiresAt: Date.now() + 3_600_000 },
      config: { projectId: 'p' },
      language: 'en-US',
    });
    await until(() => starts === 1);
    expect(calls[0]).toBe('start:en-US:chirp_3:p:tok');
    source.feed(100);
    await until(() => written.length >= 1);
    expect(atob(written[0]!).length).toBe(3200);
    onResult({ text: 'hello', isFinal: true });
    await until(() => events.some((e) => e.type === 'final'));
    onError({ message: 'Max duration of 5 minutes reached for stream', fatal: false });
    await until(() => starts === 2, 5000);
    await session.close();
    await done;
    expect(calls).toContain('stop');
  });
});

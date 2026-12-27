import { describe, expect, test } from 'bun:test';
import { createForegroundSessionHook, type ForegroundHookDeps, type ForegroundService } from './foregroundService';

type Mode = 'mic' | 'playback' | 'mic+playback';

function harness(opts: { fgs?: boolean; screen?: boolean; notifications?: 'granted' | 'prompt' | 'denied'; startFails?: boolean } = {}) {
  const calls: string[] = [];
  const stopListeners: (() => void)[] = [];
  let notifications = opts.notifications ?? 'granted';
  let playbackCb: ((active: boolean) => void) | undefined;
  let unwatched = false;
  const warnings: string[] = [];
  const service: ForegroundService = {
    async start(o) {
      calls.push(`start:${o.mode}:${o.title}:${o.text}:${o.stopLabel}`);
      if (opts.startFails) throw new Error('not allowed');
    },
    async stop() {
      calls.push('stop');
    },
    async keepScreenOn(o) {
      calls.push(`screen:${o.enabled}`);
    },
    async checkPermissions() {
      calls.push(`check:${notifications}`);
      return { notifications };
    },
    async requestPermissions() {
      calls.push('request');
      notifications = opts.notifications === 'denied' ? 'denied' : 'granted';
      return { notifications };
    },
    async addListener(ev, cb) {
      calls.push(`listen:${ev}`);
      stopListeners.push(cb as () => void);
      return { remove: async () => void calls.push('unlisten') };
    },
  };
  const deps: ForegroundHookDeps = {
    service,
    config: () => ({ foregroundService: opts.fgs ?? true, keepScreenOn: opts.screen ?? false }),
    strings: () => ({ title: 'T', text: 'running', textPlayback: 'running+call', stop: 'Stop' }),
    watchPlayback: (cb) => {
      playbackCb = cb;
      cb(false);
      return () => void (unwatched = true);
    },
    warn: (m) => void warnings.push(m),
  };
  const sessionStops: number[] = [];
  const session = { stop: async () => void sessionStops.push(1) };
  const hook = createForegroundSessionHook(deps);
  const start = () => hook.onStart!(session as never) as undefined | (() => Promise<void>);
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { calls, stopListeners, sessionStops, warnings, start, settle, setPlayback: (a: boolean) => playbackCb?.(a), isUnwatched: () => unwatched };
}

describe('android foreground session hook', () => {
  test('starts the service in mic mode with localized strings and stops it on cleanup', async () => {
    const h = harness();
    const cleanup = h.start()!;
    await h.settle();
    expect(h.calls).toEqual(['check:granted', 'listen:stopRequested', 'start:mic:T:running:Stop']);
    await cleanup();
    expect(h.calls.slice(3)).toEqual(['unlisten', 'stop']);
    expect(h.isUnwatched()).toBe(true);
  });

  test('stopRequested from the notification stops the session', async () => {
    const h = harness();
    const cleanup = h.start()!;
    await h.settle();
    h.stopListeners[0]!();
    await h.settle();
    expect(h.sessionStops).toEqual([1]);
    await cleanup();
  });

  test('requests the notification permission when it was never asked, but starts either way when denied', async () => {
    const h = harness({ notifications: 'prompt' });
    const cleanup = h.start()!;
    await h.settle();
    expect(h.calls.slice(0, 2)).toEqual(['check:prompt', 'request']);
    expect(h.calls.some((c) => c.startsWith('start:mic'))).toBe(true);
    await cleanup();

    const denied = harness({ notifications: 'denied' });
    const c2 = denied.start()!;
    await denied.settle();
    expect(denied.calls).not.toContain('request');
    expect(denied.calls.some((c) => c.startsWith('start:mic'))).toBe(true);
    await c2();
  });

  test('switches to mic+playback while a call-audio source exists, and back', async () => {
    const h = harness();
    const cleanup = h.start()!;
    await h.settle();
    h.setPlayback(true);
    await h.settle();
    h.setPlayback(false);
    await h.settle();
    const starts = h.calls.filter((c) => c.startsWith('start:') || c === 'stop');
    expect(starts).toEqual(['start:mic:T:running:Stop', 'start:mic+playback:T:running+call:Stop', 'start:mic:T:running:Stop']);
    await cleanup();
  });

  test('keep-screen-on is applied and released independently of the service', async () => {
    const h = harness({ fgs: false, screen: true });
    const cleanup = h.start()!;
    await h.settle();
    expect(h.calls).toEqual(['screen:true']);
    await cleanup();
    expect(h.calls).toEqual(['screen:true', 'screen:false']);
  });

  test('does nothing when both switches are off', () => {
    const h = harness({ fgs: false, screen: false });
    expect(h.start()).toBeUndefined();
    expect(h.calls).toEqual([]);
  });

  test('a service that fails to start never throws into the session; cleanup is still safe', async () => {
    const h = harness({ startFails: true, screen: true });
    const cleanup = h.start()!;
    await h.settle();
    expect(h.warnings).toContain('foreground service');
    await cleanup();
    expect(h.calls).not.toContain('stop');
    expect(h.calls).toContain('screen:false');
  });

  test('stopping the session while the permission dialog is open does not wait for it and never starts the service', async () => {
    const h = harness({ notifications: 'prompt' });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // replace the request with a pending dialog
    const calls = h.calls;
    const hook = createForegroundSessionHook({
      service: {
        start: async () => void calls.push('start'),
        stop: async () => void calls.push('stop'),
        keepScreenOn: async () => undefined,
        checkPermissions: async () => ({ notifications: 'prompt' }),
        requestPermissions: async () => {
          await gate;
          return { notifications: 'granted' };
        },
        addListener: async () => ({ remove: async () => undefined }),
      },
      config: () => ({ foregroundService: true, keepScreenOn: false }),
      strings: () => ({ title: 'T', text: 'x', textPlayback: 'y', stop: 'S' }),
      watchPlayback: (cb) => {
        cb(false);
        return () => undefined;
      },
      warn: () => undefined,
    });
    const cleanup = hook.onStart!({ stop: async () => undefined } as never) as () => Promise<void>;
    await h.settle();
    await cleanup(); // resolves although the dialog is still open
    release();
    await h.settle();
    expect(calls).not.toContain('start');
    expect(calls).not.toContain('stop');
  });
});

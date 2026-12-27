import { describe, expect, test } from 'bun:test';
import { classifyPlaybackSources, startPlaybackCapture, stopPlaybackCapture, type PlaybackDeps, type PlaybackSession } from './playbackController';

type Handle = { id: string; stop(): Promise<void> };

function setup(over: Partial<PlaybackDeps<Handle>> = {}, session?: Partial<PlaybackSession<Handle>> | null) {
  const log: string[] = [];
  const handle: Handle = { id: 'pb-1', stop: async () => void log.push('handle.stop') };
  const fakeSession: PlaybackSession<Handle> = {
    addSource: async (h, o) => {
      log.push(`addSource:${h.id}:${o.label}`);
      return { id: h.id };
    },
    removeSource: async (id) => void log.push(`removeSource:${id}`),
    ...session,
  };
  const deps: PlaybackDeps<Handle> = {
    isSupported: async () => ({ supported: true }),
    requestProjection: async () => {
      log.push('projection');
      return { granted: true };
    },
    createSource: async () => {
      log.push('createSource');
      return handle;
    },
    getSession: () => (session === null ? undefined : fakeSession),
    label: 'Phone audio',
    ...over,
  };
  return { deps, log };
}

describe('startPlaybackCapture', () => {
  test('consent → native source → addSource with the localized label', async () => {
    const { deps, log } = setup();
    expect(await startPlaybackCapture(deps)).toEqual({ ok: true, sourceId: 'pb-1' });
    expect(log).toEqual(['projection', 'createSource', 'addSource:pb-1:Phone audio']);
  });

  test('no live session: nothing is requested', async () => {
    const { deps, log } = setup({}, null);
    expect(await startPlaybackCapture(deps)).toEqual({ ok: false, reason: 'noSession' });
    expect(log).toEqual([]);
  });

  test('unsupported Android version stops before the consent screen', async () => {
    const { deps, log } = setup({ isSupported: async () => ({ supported: false }) });
    expect(await startPlaybackCapture(deps)).toEqual({ ok: false, reason: 'unsupported' });
    expect(log).toEqual([]);
  });

  test('declined consent does not start native capture', async () => {
    const { deps, log } = setup({ requestProjection: async () => ({ granted: false }) });
    expect(await startPlaybackCapture(deps)).toEqual({ ok: false, reason: 'denied' });
    expect(log).not.toContain('createSource');
  });

  test('an engine that cannot take a second source reports tooManySources (the session already stopped the handle)', async () => {
    const { deps, log } = setup({}, {
      addSource: async () => {
        throw Object.assign(new Error('too many concurrent sources'), { code: 'tooManySources' });
      },
    });
    expect(await startPlaybackCapture(deps)).toEqual({ ok: false, reason: 'tooManySources' });
    expect(log).not.toContain('handle.stop');
  });

  test('any other addSource failure stops the native capture again', async () => {
    const { deps, log } = setup({}, {
      addSource: async () => {
        throw new Error('engine exploded');
      },
    });
    expect(await startPlaybackCapture(deps)).toEqual({ ok: false, reason: 'failed', message: 'engine exploded' });
    expect(log).toContain('handle.stop');
  });

  test('plugin errors during consent or capture start are reported with their message', async () => {
    const a = setup({ requestProjection: async () => Promise.reject(new Error('no activity')) });
    expect(await startPlaybackCapture(a.deps)).toEqual({ ok: false, reason: 'failed', message: 'no activity' });
    const b = setup({ createSource: async () => Promise.reject(new Error('audio record failed')) });
    expect(await startPlaybackCapture(b.deps)).toEqual({ ok: false, reason: 'failed', message: 'audio record failed' });
  });
});

describe('stopPlaybackCapture / classifyPlaybackSources', () => {
  test('stop removes the source from the session', async () => {
    const { log } = setup();
    const session: PlaybackSession<Handle> = { addSource: async () => ({ id: 'x' }), removeSource: async (id) => void log.push(`remove:${id}`) };
    await stopPlaybackCapture(session, 'pb-1');
    expect(log).toEqual(['remove:pb-1']);
    await stopPlaybackCapture(undefined, 'pb-1');
  });

  test('separates the live call-audio source from ended ones and ignores other kinds', () => {
    expect(
      classifyPlaybackSources({
        mic: { id: 'mic', kind: 'mic', state: 'live' },
        a: { id: 'a', kind: 'playback', state: 'closed' },
        b: { id: 'b', kind: 'playback', state: 'live' },
        c: { id: 'c', kind: 'playback', state: 'error' },
      }),
    ).toEqual({ active: 'b', ended: ['a', 'c'] });
    expect(classifyPlaybackSources({ mic: { id: 'mic', kind: 'mic', state: 'live' } })).toEqual({ ended: [] });
  });
});

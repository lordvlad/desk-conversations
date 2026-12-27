import { describe, expect, test } from 'bun:test';
import type { Capability } from '@dc/engines';
import { remoteEngineProblem } from './controller';

const engine = (over: Partial<Capability>) => ({
  capabilities: (): Capability => ({
    streaming: true,
    interim: true,
    diarization: 'none',
    wordTimestamps: false,
    trackInput: true,
    maxConcurrentSessions: 2,
    auth: ['none'],
    backend: 'never',
    platforms: ['web'],
    offline: false,
    languages: 'dynamic',
    ...over,
  }),
});

describe('remoteEngineProblem (can the engine take a second, track-based source?)', () => {
  test('engine with track input and room for a second session is fine', () => {
    expect(remoteEngineProblem(engine({}), 1)).toBeUndefined();
  });
  test('engines that only listen to the default microphone cannot caption a tab', () => {
    expect(remoteEngineProblem(engine({ trackInput: false, maxConcurrentSessions: 1 }), 1)).toBe('noTrackInput');
  });
  test('engines limited to one session cannot run Remote next to Room', () => {
    expect(remoteEngineProblem(engine({ maxConcurrentSessions: 1 }), 1)).toBe('tooMany');
    expect(remoteEngineProblem(engine({ maxConcurrentSessions: 2 }), 2)).toBe('tooMany');
  });
});

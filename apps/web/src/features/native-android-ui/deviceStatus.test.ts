import { describe, expect, test } from 'bun:test';
import { loadDeviceInfo, statusRows } from './deviceStatus';
import { canDownloadSpeechPack, speechPackView } from './speechPack';

describe('loadDeviceInfo', () => {
  test('merges the plugin answers; a failing plugin only blanks its own rows', async () => {
    const info = await loadDeviceInfo({
      recognizer: async () => ({ available: true, onDevice: false, apiLevel: 34 }),
      keystore: async () => Promise.reject(new Error('no keystore')),
      playback: async () => ({ supported: true, apiLevel: 34 }),
    });
    expect(info).toEqual({ apiLevel: 34, recognizerAvailable: true, onDeviceAvailable: false, playbackSupported: true });
    expect(statusRows(info).map((r) => [r.id, r.value.kind])).toEqual([
      ['apiLevel', 'number'],
      ['recognizer', 'bool'],
      ['onDevice', 'bool'],
      ['keystore', 'unknown'],
      ['playback', 'bool'],
    ]);
  });

  test('the API level falls back to the playback plugin when the recognizer fails', async () => {
    const info = await loadDeviceInfo({
      recognizer: async () => Promise.reject(new Error('x')),
      keystore: async () => ({ hardwareBacked: true }),
      playback: async () => ({ supported: false, apiLevel: 28 }),
    });
    expect(info.apiLevel).toBe(28);
    expect(info.hardwareBacked).toBe(true);
  });
});

describe('speechPackView', () => {
  test('checking until the plugin answered', () => {
    expect(speechPackView({ available: undefined, apiLevel: undefined, onDevice: undefined })).toBe('checking');
    expect(speechPackView({ available: true, apiLevel: 34, onDevice: undefined })).toBe('checking');
  });
  test('no recognizer service, or Android older than 13, cannot manage packs', () => {
    expect(speechPackView({ available: false, apiLevel: 34, onDevice: undefined })).toBe('unavailable');
    expect(speechPackView({ available: true, apiLevel: 31, onDevice: 'unknown' })).toBe('needsApi');
  });
  test('only a downloadable pack offers the download', () => {
    const v = (onDevice: 'supported' | 'downloadable' | 'downloading' | 'unsupported' | 'unknown') => speechPackView({ available: true, apiLevel: 34, onDevice });
    expect(canDownloadSpeechPack(v('downloadable'))).toBe(true);
    for (const s of ['supported', 'downloading', 'unsupported', 'unknown'] as const) expect(canDownloadSpeechPack(v(s))).toBe(false);
  });
});

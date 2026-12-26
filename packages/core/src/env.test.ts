import { describe, expect, test } from 'bun:test';
import { detectRuntimeEnv, parseUserAgent } from './env';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
  chromeOld: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

describe('parseUserAgent', () => {
  test('identifies browser, version, os, mobile', () => {
    expect(parseUserAgent(UA.chromeWin)).toMatchObject({ browser: 'chrome', browserVersion: 139, os: 'windows', mobile: false });
    expect(parseUserAgent(UA.chromeAndroid)).toMatchObject({ browser: 'chrome', browserVersion: 140, os: 'android', mobile: true });
    expect(parseUserAgent(UA.edge)).toMatchObject({ browser: 'edge', browserVersion: 136 });
    expect(parseUserAgent(UA.safariIos)).toMatchObject({ browser: 'safari', browserVersion: 18, os: 'ios', mobile: true });
    expect(parseUserAgent(UA.firefox)).toMatchObject({ browser: 'firefox', os: 'linux' });
  });
});

class FakeSR {
  static available() {}
  static install() {}
  get processLocally() {
    return false;
  }
  set processLocally(_v: boolean) {}
  start() {}
}

const g = (ua: string, extra: Record<string, unknown> = {}) => ({ navigator: { userAgent: ua, hardwareConcurrency: 8 }, ...extra });

describe('detectRuntimeEnv: Web Speech capability facts (§4 notes)', () => {
  test('desktop Chrome ≥135 supports start(track); ≥139 with available/install is on-device capable', () => {
    const env = detectRuntimeEnv(g(UA.chromeWin, { webkitSpeechRecognition: FakeSR, isSecureContext: true }));
    expect(env.speechRecognition).toMatchObject({ supported: true, trackInput: true, onDevice: true });
  });
  test('Chrome 130 desktop: recognition works but no track input', () => {
    const env = detectRuntimeEnv(g(UA.chromeOld, { webkitSpeechRecognition: FakeSR }));
    expect(env.speechRecognition.trackInput).toBe(false);
  });
  test('Android Chrome never gets track input (only the default mic is used)', () => {
    const env = detectRuntimeEnv(g(UA.chromeAndroid, { webkitSpeechRecognition: FakeSR }));
    expect(env.speechRecognition).toMatchObject({ supported: true, trackInput: false });
  });
  test('Firefox: no SpeechRecognition', () => {
    expect(detectRuntimeEnv(g(UA.firefox)).speechRecognition.supported).toBe(false);
  });
  test('SharedArrayBuffer is only reported usable when cross-origin isolated', () => {
    expect(detectRuntimeEnv(g(UA.chromeWin, { SharedArrayBuffer: Uint8Array, crossOriginIsolated: false })).sharedArrayBuffer).toBe(false);
    expect(detectRuntimeEnv(g(UA.chromeWin, { SharedArrayBuffer: Uint8Array, crossOriginIsolated: true })).sharedArrayBuffer).toBe(true);
  });
  test('Capacitor native shell is detected', () => {
    const env = detectRuntimeEnv(g(UA.chromeAndroid, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } }));
    expect(env).toMatchObject({ platform: 'android', isNative: true });
  });
});

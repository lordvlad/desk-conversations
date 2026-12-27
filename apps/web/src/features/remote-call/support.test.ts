import { describe, expect, test } from 'bun:test';
import { browserFamily, detectRemoteCallSupport, isMobileUserAgent } from './support';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  chromeOS: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/139.0.0.0',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36',
};
const input = (userAgent: string, over: Partial<Parameters<typeof detectRemoteCallSupport>[0]> = {}) => ({
  hasGetDisplayMedia: true,
  isSecureContext: true,
  userAgent,
  ...over,
});

describe('detectRemoteCallSupport', () => {
  test('Chrome and Edge on Windows/ChromeOS: tab and system audio', () => {
    for (const ua of [UA.chromeWin, UA.edgeWin, UA.chromeOS]) {
      expect(detectRemoteCallSupport(input(ua))).toEqual({ supported: true, systemAudio: true });
    }
  });

  test('Chrome on macOS/Linux: tab audio only', () => {
    for (const ua of [UA.chromeMac, UA.chromeLinux]) {
      expect(detectRemoteCallSupport(input(ua))).toEqual({ supported: true, systemAudio: false });
    }
  });

  test('Firefox and Safari cannot capture audio even though they have getDisplayMedia', () => {
    expect(detectRemoteCallSupport(input(UA.firefox))).toEqual({ supported: false, reason: 'firefox' });
    expect(detectRemoteCallSupport(input(UA.safariMac))).toEqual({ supported: false, reason: 'safari' });
  });

  test('phones and tablets are rejected first, whatever the browser claims', () => {
    expect(detectRemoteCallSupport(input(UA.chromeAndroid, { hasGetDisplayMedia: false }))).toEqual({ supported: false, reason: 'mobile' });
    expect(detectRemoteCallSupport(input(UA.safariIos))).toEqual({ supported: false, reason: 'mobile' });
    expect(detectRemoteCallSupport(input(UA.chromeWin, { uaDataMobile: true }))).toEqual({ supported: false, reason: 'mobile' });
  });

  test('insecure context and missing API', () => {
    expect(detectRemoteCallSupport(input(UA.chromeWin, { isSecureContext: false }))).toEqual({ supported: false, reason: 'insecure' });
    expect(detectRemoteCallSupport(input(UA.chromeWin, { hasGetDisplayMedia: false }))).toEqual({ supported: false, reason: 'noApi' });
    expect(detectRemoteCallSupport(input('SomeBrowser/1.0'))).toEqual({ supported: false, reason: 'unknownBrowser' });
  });

  test('family detection', () => {
    expect(browserFamily(UA.edgeWin)).toBe('chromium');
    expect(browserFamily(UA.safariMac)).toBe('safari');
    expect(browserFamily(UA.firefox)).toBe('firefox');
    expect(isMobileUserAgent(UA.chromeLinux)).toBe(false);
  });
});

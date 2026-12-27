/**
 * Can this browser capture another tab's / the system's audio for a remote call (§6)? `getDisplayMedia` exists in
 * more browsers than can actually deliver audio, so this decides from the browser family:
 *  - Chrome / Edge / Opera (Chromium) on desktop: tab audio everywhere, whole-system audio on Windows and ChromeOS;
 *  - Firefox and Safari: `getDisplayMedia` never returns an audio track;
 *  - phones and tablets: no `getDisplayMedia` at all (the Android app uses playback capture instead).
 */
export type RemoteCallSupportInput = {
  hasGetDisplayMedia: boolean;
  isSecureContext: boolean;
  userAgent: string;
  /** `navigator.userAgentData?.mobile` */
  uaDataMobile?: boolean;
};

export type RemoteCallUnsupportedReason = 'insecure' | 'mobile' | 'firefox' | 'safari' | 'noApi' | 'unknownBrowser';

export type RemoteCallSupport =
  | {
      supported: true;
      /** whole-system audio can be shared (Windows/ChromeOS); elsewhere only a browser tab's audio */
      systemAudio: boolean;
    }
  | { supported: false; reason: RemoteCallUnsupportedReason };

export type BrowserFamily = 'chromium' | 'firefox' | 'safari' | 'other';

export function browserFamily(ua: string): BrowserFamily {
  if (/Firefox\/|FxiOS\//.test(ua)) return 'firefox';
  if (/Chrome\/|Chromium\/|Edg\/|EdgA\/|OPR\/|CriOS\//.test(ua)) return 'chromium';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

export const isMobileUserAgent = (ua: string, uaDataMobile?: boolean): boolean =>
  uaDataMobile === true || /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua);

export function detectRemoteCallSupport(i: RemoteCallSupportInput): RemoteCallSupport {
  if (isMobileUserAgent(i.userAgent, i.uaDataMobile)) return { supported: false, reason: 'mobile' };
  if (!i.isSecureContext) return { supported: false, reason: 'insecure' };
  const family = browserFamily(i.userAgent);
  if (family === 'firefox') return { supported: false, reason: 'firefox' };
  if (family === 'safari') return { supported: false, reason: 'safari' };
  if (!i.hasGetDisplayMedia) return { supported: false, reason: 'noApi' };
  if (family === 'other') return { supported: false, reason: 'unknownBrowser' };
  return { supported: true, systemAudio: /Windows|CrOS/.test(i.userAgent) };
}

export function currentRemoteCallSupport(): RemoteCallSupport {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userAgentData?: { mobile?: boolean } });
  return detectRemoteCallSupport({
    hasGetDisplayMedia: typeof nav?.mediaDevices?.getDisplayMedia === 'function',
    isSecureContext: typeof isSecureContext === 'boolean' ? isSecureContext : true,
    userAgent: nav?.userAgent ?? '',
    uaDataMobile: nav?.userAgentData?.mobile,
  });
}

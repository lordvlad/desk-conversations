/** Runtime capability detection (§4 `capabilities(env)`), parameterised over the global object for tests. */

export type RuntimeEnv = {
  platform: 'web' | 'android' | 'ios';
  isNative: boolean;
  browser: 'chrome' | 'edge' | 'safari' | 'firefox' | 'other';
  /** major version, 0 if unknown */
  browserVersion: number;
  os: 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'chromeos' | 'other';
  mobile: boolean;
  secureContext: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  audioWorklet: boolean;
  webgpu: boolean;
  hardwareConcurrency: number;
  deviceMemoryGB?: number;
  getUserMedia: boolean;
  getDisplayMedia: boolean;
  speechRecognition: {
    supported: boolean;
    /** `recognition.processLocally` + `SpeechRecognition.available/install` exist (Chrome ≥139 desktop) */
    onDevice: boolean;
    /** `start(MediaStreamTrack)` is supported (Chrome/Edge ≥135, desktop only) */
    trackInput: boolean;
    /** contextual biasing `recognition.phrases` exists */
    phrases: boolean;
  };
  /** Extension point: native bridges / later phases may add flags. */
  extra: Record<string, unknown>;
};

type AnyGlobal = Record<string, any>;

export function parseUserAgent(ua: string, uaData?: { mobile?: boolean; platform?: string }) {
  const edge = /Edg(?:e|A|iOS)?\/(\d+)/.exec(ua);
  const chrome = /(?:Chrome|CriOS)\/(\d+)/.exec(ua);
  const firefox = /(?:Firefox|FxiOS)\/(\d+)/.exec(ua);
  const safari = /Version\/(\d+)[\d.]* .*Safari\//.exec(ua);
  let browser: RuntimeEnv['browser'] = 'other';
  let browserVersion = 0;
  if (edge) (browser = 'edge'), (browserVersion = +edge[1]!);
  else if (firefox) (browser = 'firefox'), (browserVersion = +firefox[1]!);
  else if (chrome) (browser = 'chrome'), (browserVersion = +chrome[1]!);
  else if (safari) (browser = 'safari'), (browserVersion = +safari[1]!);

  let os: RuntimeEnv['os'] = 'other';
  if (/Android/i.test(ua)) os = 'android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'ios';
  else if (/CrOS/i.test(ua)) os = 'chromeos';
  else if (/Windows/i.test(ua)) os = 'windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macos';
  else if (/Linux|X11/i.test(ua)) os = 'linux';
  const mobile = uaData?.mobile ?? (os === 'android' || os === 'ios' || /Mobi/i.test(ua));
  return { browser, browserVersion, os, mobile };
}

export function detectRuntimeEnv(g: AnyGlobal = globalThis as AnyGlobal): RuntimeEnv {
  const nav: AnyGlobal = g.navigator ?? {};
  const ua = String(nav.userAgent ?? '');
  const { browser, browserVersion, os, mobile } = parseUserAgent(ua, nav.userAgentData);
  const SR = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  const chromium = browser === 'chrome' || browser === 'edge';
  const proto: AnyGlobal | undefined = SR?.prototype;
  const nativeBridge = g.Capacitor?.isNativePlatform?.() === true;
  const platform: RuntimeEnv['platform'] = nativeBridge
    ? (g.Capacitor.getPlatform?.() === 'ios' ? 'ios' : 'android')
    : 'web';
  return {
    platform,
    isNative: nativeBridge,
    browser,
    browserVersion,
    os,
    mobile,
    secureContext: g.isSecureContext === true,
    crossOriginIsolated: g.crossOriginIsolated === true,
    sharedArrayBuffer: typeof g.SharedArrayBuffer === 'function' && g.crossOriginIsolated === true,
    audioWorklet: typeof g.AudioWorkletNode === 'function',
    webgpu: !!nav.gpu,
    hardwareConcurrency: Number(nav.hardwareConcurrency ?? 1),
    deviceMemoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    getUserMedia: typeof nav.mediaDevices?.getUserMedia === 'function',
    getDisplayMedia: typeof nav.mediaDevices?.getDisplayMedia === 'function',
    speechRecognition: {
      supported: typeof SR === 'function',
      onDevice: !!proto && 'processLocally' in proto && typeof SR.available === 'function' && typeof SR.install === 'function',
      trackInput: typeof SR === 'function' && chromium && browserVersion >= 135 && !mobile,
      phrases: !!proto && 'phrases' in proto && typeof g.SpeechRecognitionPhrase === 'function',
    },
    extra: {},
  };
}

let cached: RuntimeEnv | undefined;
const overrides: Partial<RuntimeEnv>[] = [];

/** Cached environment, merged with overrides registered by native bridges. */
export function getRuntimeEnv(): RuntimeEnv {
  if (!cached) cached = Object.assign(detectRuntimeEnv(), ...overrides) as RuntimeEnv;
  return cached;
}
/** Native bridge / tests: merge extra facts into the env (e.g. `{ extra: { sherpa: true } }`). */
export function extendRuntimeEnv(patch: Partial<RuntimeEnv>): void {
  overrides.push(patch);
  cached = undefined;
}
export function refreshRuntimeEnv(): RuntimeEnv {
  cached = undefined;
  return getRuntimeEnv();
}

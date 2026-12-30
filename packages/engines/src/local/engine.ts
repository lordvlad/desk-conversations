/**
 * `whisper-local`: on-device Whisper + Moonshine (DESIGN §4). Transformers.js runs in a worker (WebGPU or WASM), audio is
 * cut into utterances by a voice-activity gate, a fast model produces live text and a bigger one re-decodes finals.
 */
import { getRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { SttError } from '../errors';
import type { Capability, OpenOptions, SttEngine, SttSession } from '../types';
import { WHISPER_LANGUAGES } from './languages';
import { variantId, type VariantRef } from './manifest';
import { primaryLanguage, planTier, planVariants, recommendedTier, tierSupport, TIERS_BEST_FIRST, TIER_IDS, type DeviceProfile, type TierId, type TierPlan } from './tiers';
import { acquireRunner, type PackRunner, type WorkerFactory } from './recognizer';
import { LocalSession, type LocalSessionOptions, type VoiceActivityLike } from './session';
import { getPack } from './packs';
import { readInstalled, type InstalledState, type StoreDeps } from './store';
import type { AudioSourceHandle } from '@dc/audio';

export const LOCAL_ENGINE_ID = 'whisper-local';

export type LocalEngineSettings = {
  /** `auto` picks the best installed tier the device can run */
  tier: TierId | 'auto';
  wordTimestamps: boolean;
};

export type LocalEngineDeps = {
  env?: () => RuntimeEnv;
  settings?: () => LocalEngineSettings;
  /** is WebGPU really usable (adapter obtained)? default: probes `navigator.gpu.requestAdapter()` once */
  probeWebGpu?: () => Promise<boolean>;
  installed?: () => Promise<InstalledState>;
  store?: StoreDeps;
  workerFactory?: WorkerFactory;
  /** injected voice activity detector for a source (P3's Silero); default: built-in energy gate */
  vad?: (source: AudioSourceHandle) => VoiceActivityLike | undefined;
  /** diagnostics: the tier plan chosen for a session */
  onPlan?: (plan: TierPlan) => void;
  /** diagnostics: every finished decode */
  onDecode?: LocalSessionOptions['onDecode'];
};

const DEFAULT_SETTINGS: LocalEngineSettings = { tier: 'auto', wordTimestamps: true };

let webGpuProbe: Promise<boolean> | undefined;
/** `navigator.gpu` exists and hands out an adapter (cached; headless/blocklisted GPUs return null). */
export function probeWebGpu(): Promise<boolean> {
  webGpuProbe ??= (async () => {
    const gpu = (globalThis.navigator as (Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }) | undefined)?.gpu;
    if (!gpu) return false;
    try {
      return (await gpu.requestAdapter()) != null;
    } catch {
      return false;
    }
  })();
  return webGpuProbe;
}

export function deviceProfile(env: RuntimeEnv, webgpu: boolean): DeviceProfile {
  const g = globalThis as { Worker?: unknown; WebAssembly?: unknown; caches?: unknown };
  return {
    webgpu,
    memoryGB: env.deviceMemoryGB,
    cores: env.hardwareConcurrency,
    supported: typeof g.Worker === 'function' && typeof g.WebAssembly === 'object' && g.caches !== undefined && env.secureContext,
  };
}

export type TierChoice = { plan: TierPlan; missing: VariantRef[] } | { plan?: undefined; reason: 'unsupported-language' | 'tier-unsupported' | 'none-installed'; tier?: TierId };

/**
 * Which tier to run. `auto`: the best tier the device supports whose models are all downloaded. An explicit tier is
 * used as is (and reports what is still missing). Pure: callers pass the facts.
 */
export function chooseTier(
  setting: TierId | 'auto',
  language: string,
  device: DeviceProfile,
  installed: ReadonlySet<string>,
): TierChoice {
  const lang = primaryLanguage(language);
  if (!WHISPER_LANGUAGES.includes(lang)) return { reason: 'unsupported-language' };
  const missingOf = (plan: TierPlan) => planVariants(plan).filter((v) => !installed.has(variantId(v)));
  if (setting !== 'auto') {
    if (!tierSupport(setting, device).ok) return { reason: 'tier-unsupported', tier: setting };
    const plan = planTier(setting, language, device.webgpu);
    return plan ? { plan, missing: missingOf(plan) } : { reason: 'tier-unsupported', tier: setting };
  }
  for (const tier of TIERS_BEST_FIRST) {
    if (!tierSupport(tier, device).ok) continue;
    const plan = planTier(tier, language, device.webgpu);
    if (!plan) continue;
    const missing = missingOf(plan);
    if (missing.length === 0) return { plan, missing };
  }
  // nothing installed: report the recommended tier's plan so the error can name what to download
  const rec = recommendedTier(device);
  const plan = planTier(rec, language, device.webgpu);
  return plan ? { plan, missing: missingOf(plan) } : { reason: 'none-installed' };
}

const CAPABILITY_LANGUAGES = [...WHISPER_LANGUAGES];

export function createLocalEngine(deps: LocalEngineDeps = {}): SttEngine {
  const getEnv = deps.env ?? getRuntimeEnv;
  const settings = () => ({ ...DEFAULT_SETTINGS, ...deps.settings?.() });
  const installedState = deps.installed ?? (() => readInstalled(deps.store));

  function capabilities(env: RuntimeEnv): Capability {
    const profile = deviceProfile(env, env.webgpu);
    const cores = env.hardwareConcurrency;
    return {
      streaming: false,
      interim: true,
      diarization: 'none',
      wordTimestamps: settings().tier !== 'lite',
      trackInput: true,
      timeBase: 'open',
      // models are shared between sessions, but every guest adds decode load
      maxConcurrentSessions: profile.webgpu ? 3 : cores >= 8 ? 2 : 1,
      auth: ['none'],
      backend: 'never',
      platforms: ['web', 'android', 'ios'],
      offline: true,
      languages: CAPABILITY_LANGUAGES,
    };
  }

  return {
    id: LOCAL_ENGINE_ID,
    label: 'On-device Whisper & Moonshine',
    privacyKey: 'whisper-local.privacy',
    capabilities,
    unavailableReason(env) {
      if (!env.secureContext) return { code: 'insecure-context', message: 'On-device models need a secure (HTTPS) connection.' };
      const profile = deviceProfile(env, env.webgpu);
      if (!profile.supported) return { code: 'unsupported', message: 'This browser lacks Web Workers, WebAssembly or the Cache API.' };
      const lite = tierSupport('lite', profile);
      if (!lite.ok) return { code: 'low-memory', message: 'This device has too little memory for on-device models.' };
      return undefined;
    },
    configSchema: { type: 'object', properties: {} },
    async open(opts: OpenOptions): Promise<SttSession> {
      const env = getEnv();
      const s = settings();
      const webgpu = deviceProfile(env, true).supported && env.webgpu ? await (deps.probeWebGpu ?? probeWebGpu)() : false;
      const device = deviceProfile(env, webgpu);
      if (!device.supported) throw new SttError('unsupported', 'On-device models are not supported here', { fatal: true });
      const installed = await installedState();
      const choice = chooseTier(s.tier, opts.language, device, installed.variants);
      if (!choice.plan) {
        if (choice.reason === 'unsupported-language') {
          throw new SttError('language-not-supported', `On-device models do not support ${opts.language}`, { fatal: true });
        }
        throw new SttError(choice.reason === 'tier-unsupported' ? 'tier-unsupported' : 'model-not-downloaded', 'No usable on-device model for this device and language', { fatal: true });
      }
      if (choice.missing.length > 0) {
        throw new SttError(
          'model-not-downloaded',
          `On-device models not downloaded: ${choice.missing.map((m) => m.pack).join(', ')}. Open Settings → On-device models.`,
          { fatal: true },
        );
      }
      if (!installed.runtime) throw new SttError('model-not-downloaded', 'The on-device runtime is not downloaded', { fatal: true });
      deps.onPlan?.(choice.plan);

      const threads = Math.max(1, Math.min(4, Math.floor(env.hardwareConcurrency / 2)));
      const factory = deps.workerFactory;
      const interim: PackRunner = acquireRunner(choice.plan.interim, { threads, factory });
      const sameVariant = variantId(choice.plan.interim) === variantId(choice.plan.final);
      const final: PackRunner = sameVariant ? interim : acquireRunner(choice.plan.final, { threads, factory });
      const finalSpec = getPack(choice.plan.final.pack);
      const session = new LocalSession({
        source: opts.source,
        language: opts.language,
        interim,
        final,
        vad: deps.vad?.(opts.source),
        wordTimestamps: s.wordTimestamps && finalSpec?.wordTimestamps === true,
        signal: opts.signal,
        onDecode: deps.onDecode,
      });
      session.start();
      return session;
    },
  };
}

export { TIER_IDS };

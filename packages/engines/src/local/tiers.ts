/**
 * Device tiers for the on-device engine (DESIGN §4: "Hidden on devices without WebGPU or with <4 GB RAM; those get
 * Moonshine-tiny on WASM"). A tier fixes *which packs* run for a speech language: a small fast model for interim text
 * and a larger one that re-decodes finished utterances.
 */
import { getPack, type LocalDevice, type PackId, type PackSpec } from './packs';

export type TierId = 'lite' | 'balanced' | 'max';
export const TIER_IDS: readonly TierId[] = ['lite', 'balanced', 'max'];

export type DeviceProfile = {
  webgpu: boolean;
  /** `navigator.deviceMemory` in GB (capped at 8 by browsers); undefined on Safari/Firefox */
  memoryGB: number | undefined;
  cores: number;
  /** Workers, WebAssembly and the Cache API are there */
  supported: boolean;
};

export type TierProblem = 'unsupported' | 'low-memory' | 'no-webgpu' | 'memory-unknown' | 'few-cores';

export type TierSupport = { ok: true } | { ok: false; problem: TierProblem };

/** Whether a device can run a tier; `problem` is an i18n key suffix (`localModels:problem.<problem>`). */
export function tierSupport(tier: TierId, d: DeviceProfile): TierSupport {
  if (!d.supported) return { ok: false, problem: 'unsupported' };
  const mem = d.memoryGB;
  switch (tier) {
    case 'lite':
      return mem !== undefined && mem < 1 ? { ok: false, problem: 'low-memory' } : { ok: true };
    case 'balanced':
      if (mem !== undefined && mem < 4) return { ok: false, problem: 'low-memory' };
      if (!d.webgpu && d.cores < 4) return { ok: false, problem: 'few-cores' };
      return { ok: true };
    case 'max':
      if (!d.webgpu) return { ok: false, problem: 'no-webgpu' };
      if (mem === undefined) return { ok: false, problem: 'memory-unknown' };
      if (mem < 8) return { ok: false, problem: 'low-memory' };
      return { ok: true };
  }
}

export function recommendedTier(d: DeviceProfile): TierId {
  for (const t of ['max', 'balanced'] as const) if (tierSupport(t, d).ok) return t;
  return 'lite';
}

/** Best → smallest order used by `auto`. */
export const TIERS_BEST_FIRST: readonly TierId[] = ['max', 'balanced', 'lite'];

export const primaryLanguage = (bcp47: string): string => bcp47.toLowerCase().split(/[-_]/)[0] ?? '';

export function packSupportsLanguage(pack: PackSpec, language: string): boolean {
  return pack.languages === 'multilingual' || pack.languages.includes(primaryLanguage(language));
}

export type TierPlan = {
  tier: TierId;
  /** fast model producing live (interim) text; always runs on WASM (CPU threads) so the GPU stays free for `final` */
  interim: { pack: PackId; device: 'wasm' };
  /** model re-decoding finished utterances; the same as `interim` when one model does both */
  final: { pack: PackId; device: LocalDevice };
};

/**
 * The packs a tier uses for `language`. `webgpu` says whether the device has a usable WebGPU adapter: the final model
 * then runs there (and a WebGPU-only pack needs it), otherwise on WASM. `undefined`: nothing in this tier fits.
 */
export function planTier(tier: TierId, language: string, webgpu: boolean): TierPlan | undefined {
  const english = primaryLanguage(language) === 'en';
  const interim: PackId = english ? (tier !== 'lite' && webgpu ? 'moonshine-base' : 'moonshine-tiny') : 'whisper-base';
  const final: PackId = tier === 'lite' ? interim : tier === 'balanced' ? 'whisper-small' : 'whisper-large-v3-turbo';
  const ip = getPack(interim);
  const fp = getPack(final);
  if (!ip || !fp || !ip.variants.wasm || !packSupportsLanguage(ip, language) || !packSupportsLanguage(fp, language)) return undefined;
  const finalDevice: LocalDevice | undefined = tier !== 'lite' && fp.variants.webgpu && webgpu ? 'webgpu' : fp.variants.wasm ? 'wasm' : undefined;
  if (!finalDevice) return undefined;
  return { tier, interim: { pack: interim, device: 'wasm' }, final: { pack: final, device: finalDevice } };
}

/** Distinct (pack, device) variants a plan needs. */
export function planVariants(plan: TierPlan): { pack: PackId; device: LocalDevice }[] {
  const same = plan.interim.pack === plan.final.pack && plan.interim.device === plan.final.device;
  return same ? [plan.interim] : [plan.interim, plan.final];
}

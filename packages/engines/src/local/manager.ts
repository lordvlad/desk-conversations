/**
 * View model of the model manager (Settings → On-device models): per tier, which models a speech language needs, what
 * is already downloaded and what a download would cost. Pure: callers pass the device facts and the installed state.
 */
import { runtimeResources, sumBytes, variantResources, type PinnedResource, type VariantRef } from './manifest';
import { PACKS, getPack, type PackId } from './packs';
import { packCachedBytes, type InstalledState } from './store';
import { planTier, planVariants, recommendedTier, tierSupport, TIER_IDS, type DeviceProfile, type TierId, type TierPlan, type TierSupport } from './tiers';

export type TierEntry = {
  ref: VariantRef;
  /** what the model does in this tier: live text, re-decoding finished utterances, or both */
  role: 'interim' | 'final' | 'both';
  bytes: number;
  installed: boolean;
};

export type TierOverview = {
  tier: TierId;
  support: TierSupport;
  recommended: boolean;
  /** `undefined`: the tier has no model for the language (for instance a WebGPU-only model on a WASM device) */
  plan?: TierPlan;
  entries: TierEntry[];
  /** bytes a download would fetch right now (missing models plus the runtime, if that is missing too) */
  missingBytes: number;
  /** every model of the plan and the runtime are cached */
  complete: boolean;
};

export function overviewTier(tier: TierId, language: string, device: DeviceProfile, installed: InstalledState): TierOverview {
  const support = tierSupport(tier, device);
  const recommended = recommendedTier(device) === tier;
  const plan = planTier(tier, language, device.webgpu);
  if (!plan) return { tier, support, recommended, entries: [], missingBytes: 0, complete: false };
  const variants = planVariants(plan);
  const entries: TierEntry[] = variants.map((ref) => {
    const resources = variantResources(ref);
    const isInterim = ref.pack === plan.interim.pack && ref.device === plan.interim.device;
    const isFinal = ref.pack === plan.final.pack && ref.device === plan.final.device;
    return {
      ref,
      role: isInterim && isFinal ? 'both' : isInterim ? 'interim' : 'final',
      bytes: sumBytes(resources),
      installed: installed.variants.has(`${ref.pack}:${ref.device}`),
    };
  });
  const todo = downloadTodo(
    entries.filter((e) => !e.installed).map((e) => e.ref),
    installed,
  );
  return { tier, support, recommended, plan, entries, missingBytes: sumBytes(todo), complete: todo.length === 0 };
}

export function overviewTiers(language: string, device: DeviceProfile, installed: InstalledState): TierOverview[] {
  return TIER_IDS.map((t) => overviewTier(t, language, device, installed));
}

/** Files a download of `variants` still has to fetch: every uncached file of the variants, plus the runtime unless cached. */
export function downloadTodo(variants: readonly VariantRef[], installed: InstalledState): PinnedResource[] {
  const seen = new Set<string>();
  const out: PinnedResource[] = [];
  for (const r of [...runtimeResources(), ...variants.flatMap(variantResources)]) {
    if (seen.has(r.key) || installed.keys.get(r.key) === r.bytes) continue;
    seen.add(r.key);
    out.push(r);
  }
  return out;
}

export type InstalledPack = { pack: PackId; bytes: number; devices: string[] };

/** Packs with at least one cached byte, for the "downloaded models" list (delete buttons). */
export function installedPacks(installed: InstalledState): InstalledPack[] {
  const out: InstalledPack[] = [];
  for (const { id } of PACKS) {
    const bytes = packCachedBytes(id, installed);
    if (bytes <= 0) continue;
    const spec = getPack(id);
    const devices = (['wasm', 'webgpu'] as const).filter((d) => spec?.variants[d] && installed.variants.has(`${id}:${d}`));
    out.push({ pack: id, bytes, devices });
  }
  return out;
}

/** Bytes of the ONNX runtime files in the cache. */
export function runtimeCachedBytes(installed: InstalledState): number {
  return runtimeResources().reduce((n, r) => n + (installed.keys.get(r.key) ?? 0), 0);
}

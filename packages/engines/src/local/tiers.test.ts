import { describe, expect, test } from 'bun:test';
import { chooseTier } from './engine';
import { planTier, planVariants, recommendedTier, tierSupport, type DeviceProfile } from './tiers';

const dev = (o: Partial<DeviceProfile> = {}): DeviceProfile => ({ webgpu: true, memoryGB: 8, cores: 8, supported: true, ...o });

describe('device tiers', () => {
  test('support depends on WebGPU, memory and cores', () => {
    expect(tierSupport('max', dev())).toEqual({ ok: true });
    expect(tierSupport('max', dev({ webgpu: false }))).toEqual({ ok: false, problem: 'no-webgpu' });
    expect(tierSupport('max', dev({ memoryGB: 4 }))).toEqual({ ok: false, problem: 'low-memory' });
    expect(tierSupport('max', dev({ memoryGB: undefined }))).toEqual({ ok: false, problem: 'memory-unknown' });
    expect(tierSupport('balanced', dev({ webgpu: false, cores: 2 }))).toEqual({ ok: false, problem: 'few-cores' });
    expect(tierSupport('balanced', dev({ webgpu: false, cores: 8, memoryGB: 2 }))).toEqual({ ok: false, problem: 'low-memory' });
    expect(tierSupport('lite', dev({ webgpu: false, memoryGB: 2, cores: 2 }))).toEqual({ ok: true });
    expect(tierSupport('lite', dev({ memoryGB: 0.5 }))).toEqual({ ok: false, problem: 'low-memory' });
    expect(tierSupport('lite', dev({ supported: false }))).toEqual({ ok: false, problem: 'unsupported' });
  });

  test('recommendation: best tier the device allows', () => {
    expect(recommendedTier(dev())).toBe('max');
    expect(recommendedTier(dev({ memoryGB: 4 }))).toBe('balanced');
    expect(recommendedTier(dev({ webgpu: false, cores: 8 }))).toBe('balanced');
    expect(recommendedTier(dev({ webgpu: false, memoryGB: 2, cores: 4 }))).toBe('lite');
  });

  test('plans: Moonshine for English interim, Whisper-base otherwise; final model runs on WebGPU when there is one', () => {
    expect(planTier('lite', 'en-US', false)).toEqual({ tier: 'lite', interim: { pack: 'moonshine-tiny', device: 'wasm' }, final: { pack: 'moonshine-tiny', device: 'wasm' } });
    expect(planTier('balanced', 'en-GB', true)).toEqual({
      tier: 'balanced',
      interim: { pack: 'moonshine-base', device: 'wasm' },
      final: { pack: 'whisper-small', device: 'webgpu' },
    });
    expect(planTier('balanced', 'de-DE', false)).toEqual({
      tier: 'balanced',
      interim: { pack: 'whisper-base', device: 'wasm' },
      final: { pack: 'whisper-small', device: 'wasm' },
    });
    expect(planTier('lite', 'de', true)?.final).toEqual({ pack: 'whisper-base', device: 'wasm' });
    // turbo only exists as a WebGPU variant
    expect(planTier('max', 'de', false)).toBeUndefined();
    expect(planVariants(planTier('lite', 'de', true)!)).toHaveLength(1);
    expect(planVariants(planTier('max', 'en', true)!).map((v) => `${v.pack}:${v.device}`)).toEqual(['moonshine-base:wasm', 'whisper-large-v3-turbo:webgpu']);
  });

  test('auto picks the best installed tier; nothing installed names the recommended tier\'s downloads', () => {
    const installed = new Set(['moonshine-tiny:wasm']);
    const auto = chooseTier('auto', 'en-US', dev(), installed);
    expect(auto.plan?.tier).toBe('lite');
    expect(auto.plan && 'missing' in auto && auto.missing).toEqual([]);

    const none = chooseTier('auto', 'en-US', dev(), new Set());
    expect(none.plan?.tier).toBe('max');
    expect('missing' in none && none.missing.map((m) => m.pack)).toEqual(['moonshine-base', 'whisper-large-v3-turbo']);

    const full = chooseTier('auto', 'de', dev(), new Set(['whisper-base:wasm', 'whisper-small:webgpu']));
    expect(full.plan?.tier).toBe('balanced');
  });

  test('explicit tier is honoured or rejected by device support; unknown languages are refused', () => {
    expect(chooseTier('max', 'en', dev({ webgpu: false }), new Set())).toEqual({ reason: 'tier-unsupported', tier: 'max' });
    expect(chooseTier('lite', 'en', dev(), new Set()).plan?.tier).toBe('lite');
    expect(chooseTier('auto', 'tlh', dev(), new Set())).toEqual({ reason: 'unsupported-language' });
  });
});

import { describe, expect, test } from 'bun:test';
import { downloadTodo, installedPacks, overviewTier, overviewTiers } from './manager';
import { runtimeResources, variantResources } from './manifest';
import type { InstalledState } from './store';
import type { DeviceProfile } from './tiers';

const empty = (): InstalledState => ({ runtime: false, variants: new Set(), keys: new Map() });
const withVariants = (...refs: { pack: never; device: never }[]): InstalledState => {
  const s = empty();
  for (const r of runtimeResources()) s.keys.set(r.key, r.bytes);
  s.runtime = true;
  for (const ref of refs) {
    for (const r of variantResources(ref)) s.keys.set(r.key, r.bytes);
    s.variants.add(`${(ref as { pack: string }).pack}:${(ref as { device: string }).device}`);
  }
  return s;
};
const wasmBox: DeviceProfile = { webgpu: false, memoryGB: 4, cores: 4, supported: true };
const gpuBox: DeviceProfile = { webgpu: true, memoryGB: 8, cores: 8, supported: true };

describe('overviewTier', () => {
  test('English lite = one Moonshine model that does both jobs; cost includes the runtime', () => {
    const o = overviewTier('lite', 'en-US', wasmBox, empty());
    expect(o.entries).toHaveLength(1);
    expect(o.entries[0]).toMatchObject({ ref: { pack: 'moonshine-tiny', device: 'wasm' }, role: 'both', installed: false });
    const runtime = runtimeResources().reduce((n, r) => n + r.bytes, 0);
    expect(o.missingBytes).toBe(o.entries[0]!.bytes + runtime);
    expect(o.complete).toBe(false);
  });

  test('German lite uses multilingual Whisper base', () => {
    const o = overviewTier('lite', 'de-DE', wasmBox, empty());
    expect(o.entries.map((e) => e.ref.pack)).toEqual(['whisper-base']);
  });

  test('balanced = interim model + Whisper small; installed parts are not counted again', () => {
    const none = overviewTier('balanced', 'de-DE', wasmBox, empty());
    expect(none.entries.map((e) => [e.ref.pack, e.role])).toEqual([
      ['whisper-base', 'interim'],
      ['whisper-small', 'final'],
    ]);
    const some = overviewTier('balanced', 'de-DE', wasmBox, withVariants({ pack: 'whisper-base', device: 'wasm' } as never));
    expect(some.entries.map((e) => e.installed)).toEqual([true, false]);
    expect(some.missingBytes).toBe(none.entries[1]!.bytes);
    const all = overviewTier('balanced', 'de-DE', wasmBox, withVariants({ pack: 'whisper-base', device: 'wasm' } as never, { pack: 'whisper-small', device: 'wasm' } as never));
    expect(all.complete).toBe(true);
    expect(all.missingBytes).toBe(0);
  });

  test('max needs WebGPU; on a GPU device it plans the WebGPU variant of the large model', () => {
    const no = overviewTier('max', 'en', wasmBox, empty());
    expect(no.support).toEqual({ ok: false, problem: 'no-webgpu' });
    expect(no.plan).toBeUndefined();
    const yes = overviewTier('max', 'en', gpuBox, empty());
    expect(yes.support.ok).toBe(true);
    expect(yes.recommended).toBe(true);
    expect(yes.entries.at(-1)?.ref).toEqual({ pack: 'whisper-large-v3-turbo', device: 'webgpu' });
  });

  test('exactly one tier is recommended', () => {
    for (const d of [wasmBox, gpuBox, { ...wasmBox, memoryGB: 1 }]) {
      expect(overviewTiers('en', d, empty()).filter((t) => t.recommended)).toHaveLength(1);
    }
  });
});

describe('downloadTodo / installedPacks', () => {
  test('a partially cached variant only fetches the missing files', () => {
    const files = variantResources({ pack: 'moonshine-tiny', device: 'wasm' });
    const s = empty();
    for (const r of runtimeResources()) s.keys.set(r.key, r.bytes);
    for (const r of files.slice(0, 3)) s.keys.set(r.key, r.bytes);
    // a file with the wrong size is not "cached"
    s.keys.set(files[3]!.key, files[3]!.bytes - 1);
    const todo = downloadTodo([{ pack: 'moonshine-tiny', device: 'wasm' }], s);
    expect(todo.map((r) => r.key)).toEqual(files.slice(3).map((r) => r.key));
  });

  test('lists packs that have cached bytes', () => {
    expect(installedPacks(empty())).toEqual([]);
    const s = withVariants({ pack: 'whisper-small', device: 'wasm' } as never);
    const list = installedPacks(s);
    expect(list.map((p) => p.pack)).toEqual(['whisper-small']);
    expect(list[0]!.devices).toEqual(['wasm']);
    expect(list[0]!.bytes).toBeGreaterThan(300e6);
  });
});

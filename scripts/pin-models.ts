/**
 * Re-pins the on-device model catalog: `bun scripts/pin-models.ts`
 *
 * For every pack in packages/engines/src/local/packs.ts this resolves the current commit of the Hugging Face repo,
 * lists the files the engine loads (config/tokenizer + the two ONNX graphs of the chosen dtype) and records their
 * size and SHA-256 (LFS files: from the hub's LFS metadata; small files: hashed here). It also hashes the ONNX Runtime
 * WASM runtime from jsDelivr. Output: packages/engines/src/local/manifest.json (commit it; the app only ever downloads
 * these exact revisions and refuses bytes whose hash differs).
 *
 * Review the diff before committing: a changed revision means different model bytes.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ORT_CDN, ORT_FILES, ORT_VERSION, PACKS, packDevices, packFilePaths } from '../packages/engines/src/local/packs';

const OUT = join(import.meta.dir, '..', 'packages', 'engines', 'src', 'local', 'manifest.json');
const HF = 'https://huggingface.co';

type TreeEntry = { type: string; path: string; size: number; lfs?: { oid: string; size: number } };

async function json<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return (await res.json()) as T;
}

async function sha256Of(url: string): Promise<{ sha256: string; bytes: number }> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

const previous = (await Bun.file(OUT).exists()) ? await Bun.file(OUT).json() : undefined;
const only = process.argv.slice(2);
const packs: Record<string, unknown> = {};

for (const spec of PACKS) {
  if (only.length > 0 && !only.includes(spec.id)) {
    packs[spec.id] = previous?.packs?.[spec.id];
    continue;
  }
  const info = await json<{ sha: string }>(`${HF}/api/models/${spec.repo}`);
  const revision = info.sha;
  const tree = new Map<string, TreeEntry>();
  for (const dir of ['', '/onnx']) {
    for (const e of await json<TreeEntry[]>(`${HF}/api/models/${spec.repo}/tree/${revision}${dir}`)) {
      if (e.type === 'file') tree.set(e.path, e);
    }
  }
  const hashes = new Map<string, { bytes: number; sha256: string }>();
  const variants: Record<string, { files: { path: string; bytes: number; sha256: string }[] }> = {};
  for (const device of packDevices(spec)) {
    const files: { path: string; bytes: number; sha256: string }[] = [];
    for (const path of packFilePaths(spec, device)) {
      let h = hashes.get(path);
      if (!h) {
        const e = tree.get(path);
        if (!e) throw new Error(`${spec.repo}@${revision} has no ${path}`);
        if (e.lfs) h = { bytes: e.lfs.size, sha256: e.lfs.oid };
        else {
          const got = await sha256Of(`${HF}/${spec.repo}/resolve/${revision}/${path}`);
          if (got.bytes !== e.size) throw new Error(`${path}: size ${got.bytes} != tree ${e.size}`);
          h = got;
        }
        hashes.set(path, h);
      }
      files.push({ path, ...h });
    }
    variants[device] = { files };
    console.log(`${spec.id.padEnd(24)} ${device.padEnd(7)} ${revision.slice(0, 10)}  ${(files.reduce((n, f) => n + f.bytes, 0) / 1e6).toFixed(1)} MB  (${files.length} files)`);
  }
  packs[spec.id] = { repo: spec.repo, revision, variants };
}

const runtime = [];
for (const file of ORT_FILES) {
  const got = await sha256Of(`${ORT_CDN}${file}`);
  runtime.push({ file, url: `${ORT_CDN}${file}`, bytes: got.bytes, sha256: got.sha256 });
  console.log(`runtime ${file}  ${(got.bytes / 1e6).toFixed(1)} MB`);
}

await Bun.write(OUT, `${JSON.stringify({ ortVersion: ORT_VERSION, runtime, packs }, null, 2)}\n`);
console.log(`wrote ${OUT}`);

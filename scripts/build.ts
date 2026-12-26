/**
 * Production build → dist/ (`bun run build`). BASE_PATH (default `/`, CI uses `/desk-conversations/`) is baked into
 * the manifest and `<meta name="dc-base">`; every asset URL is relative, so the output also works from any sub-path.
 *
 *  1. bundle apps/web/index.html (relative URLs, splitting, minified, external sourcemaps)
 *  2. patch html + web manifest for BASE_PATH
 *  3. copy apps/web/public/*, bundle worker/worklet sources to workers/*.js
 *  4. build sw.js into the dist root with a precache manifest of every other file and a content-derived VERSION
 */
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { normalizeBasePath } from '../apps/web/src/pwa/basePath';
import {
  buildPrecacheManifest,
  computeVersion,
  findAbsoluteUrls,
  patchManifest,
  setBaseMeta,
  sha256Hex,
  type WebManifest,
} from '../apps/web/src/pwa/swVersion';
import {
  DIST,
  INDEX_HTML,
  PUBLIC_DIR,
  ROOT,
  WEB,
  WORKERS_DIR,
  buildServiceWorker,
  copyOrtAssets,
  findWorkerEntries,
  kb,
  productionDefine,
} from './lib/shell';

const base = normalizeBasePath(process.env.BASE_PATH);
const MANIFEST = 'manifest.webmanifest';

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) out.push(relative(dir, join(e.parentPath, e.name)).split('\\').join('/'));
  }
  return out.sort();
}

function fail(message: string, logs: readonly unknown[] = []): never {
  console.error(`build failed: ${message}`);
  for (const l of logs) console.error(String(l));
  process.exit(1);
}

await rm(DIST, { recursive: true, force: true });

// 1. app bundle
const app = await Bun.build({
  entrypoints: [INDEX_HTML],
  outdir: DIST,
  target: 'browser',
  minify: true,
  sourcemap: 'external',
  splitting: true,
  publicPath: './',
  define: productionDefine,
});
if (!app.success) fail('app bundle', app.logs);

// 2. html + manifest
const indexPath = join(DIST, 'index.html');
let html = setBaseMeta(await Bun.file(indexPath).text(), base);
const manifestLink = /(<link\s+rel=["']manifest["']\s+href=["'])\.\/([^"']+)(["'])/i.exec(html);
if (!manifestLink) fail('index.html has no <link rel="manifest" href="./…"> (the bundler hashes it; build.ts rewrites it)');
const hashedManifest = join(DIST, manifestLink[2] as string);
const manifestSource = JSON.parse(await readFile(hashedManifest, 'utf8')) as WebManifest;
await writeFile(join(DIST, MANIFEST), `${JSON.stringify(patchManifest(manifestSource, base), null, 2)}\n`);
await rm(hashedManifest);
html =
  html.slice(0, manifestLink.index) +
  `${manifestLink[1]}./${MANIFEST}${manifestLink[3]}` +
  html.slice(manifestLink.index + manifestLink[0].length);
await writeFile(indexPath, html);

// 3. public files (manifest.webmanifest is the bundled+patched one) and workers
await cp(PUBLIC_DIR, DIST, {
  recursive: true,
  filter: (src) => relative(PUBLIC_DIR, src) !== MANIFEST,
});
const workers = await findWorkerEntries();
if (workers.size > 0) {
  const w = await Bun.build({
    entrypoints: [...workers.values()],
    outdir: join(DIST, WORKERS_DIR),
    target: 'browser',
    format: 'esm',
    minify: true,
    sourcemap: 'external',
    naming: '[name].[ext]',
    define: productionDefine,
  });
  if (!w.success) fail('worker bundles', w.logs);
  await copyOrtAssets(DIST);
}

// 4. service worker
const files = await listFiles(DIST);
const precache = buildPrecacheManifest(files);
const entries = await Promise.all(
  precache.map(async (path) => ({ path, sha256: sha256Hex(await readFile(join(DIST, path))) })),
);
// the worker's own logic is part of the version too, so a logic-only change rolls the cache
for (const src of ['sw.ts', 'pwa/swCore.ts']) {
  entries.push({ path: `~${src}`, sha256: sha256Hex(await readFile(join(WEB, 'src', src))) });
}
const version = computeVersion(entries);
await writeFile(join(DIST, 'sw.js'), await buildServiceWorker({ version, precache, dev: false }));

// checks: nothing root-absolute in html/css, everything referenced by the precache exists
const bad: string[] = [];
for (const f of files.filter((f) => /\.(html|css)$/.test(f))) {
  for (const url of findAbsoluteUrls(await Bun.file(join(DIST, f)).text())) bad.push(`${f}: ${url}`);
}
if (bad.length > 0) fail(`root-absolute URLs would break under BASE_PATH:\n  ${bad.join('\n  ')}`);
if (!precache.includes('index.html')) fail('dist/index.html missing');

// summary
const all = await listFiles(DIST);
const sized = await Promise.all(all.map(async (f) => ({ f, size: Bun.file(join(DIST, f)).size })));
const total = sized.reduce((n, s) => n + s.size, 0);
const js = sized.filter((s) => s.f.endsWith('.js') && !s.f.startsWith(`${WORKERS_DIR}/`) && s.f !== 'sw.js');
const jsGzip = (
  await Promise.all(js.map(async (s) => Bun.gzipSync(new Uint8Array(await Bun.file(join(DIST, s.f)).arrayBuffer())).length))
).reduce((a, b) => a + b, 0);
console.log(`built ${relative(ROOT, DIST)}/ for base ${base}  (cache version ${version})`);
console.log(`  ${all.length} files, ${kb(total)} total; app js ${kb(js.reduce((n, s) => n + s.size, 0))} (${kb(jsGzip)} gzip)`);
console.log(`  precache: ${precache.length} files; workers: ${workers.size}`);
for (const s of [...sized].sort((a, b) => b.size - a.size).slice(0, 6)) console.log(`  ${kb(s.size).padStart(10)}  ${s.f}`);

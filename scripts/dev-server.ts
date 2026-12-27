/**
 * Dev server (started by scripts/dev.ts with NODE_ENV=development; PORT overrides the default 3000).
 * The page is served through Bun's HTML import (HMR); `sw.js`, worker bundles and apps/web/public/* are served on
 * demand. No COOP/COEP headers here — the service worker adds them exactly as in production, so dev exercises the
 * same one-time-reload isolation path (§10.1).
 */
import index from '../apps/web/index.html';
import {
  PUBLIC_DIR,
  WORKERS_DIR,
  buildServiceWorker,
  buildWorkerBundle,
  findWorkerEntries,
  isFile,
  mimeFor,
  ortAssetPath,
  resolveUnder,
} from './lib/shell';

const port = Number(process.env.PORT ?? 3000);
const NO_CACHE = { 'Cache-Control': 'no-cache' };

const script = (body: string): Response =>
  new Response(body, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', ...NO_CACHE } });

const failure = (what: string, e: unknown): Response => {
  const message = e instanceof Error ? e.message : String(e);
  console.error(`[dev] ${what}: ${message}`);
  return new Response(`${what}: ${message}`, { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};

const server = Bun.serve({
  port,
  development: { hmr: true, console: true },
  routes: {
    '/': index,
    '/index.html': index,
    '/sw.js': async () => {
      try {
        return script(await buildServiceWorker({ version: 'dev', precache: [], dev: true }));
      } catch (e) {
        return failure('sw.js build failed', e);
      }
    },
    // onnxruntime-web runtime (.mjs/.wasm) for the analysis workers, straight from node_modules
    [`/${WORKERS_DIR}/ort/:file`]: (req) => {
      const path = ortAssetPath(req.params.file);
      if (!path) return new Response('not found', { status: 404 });
      return new Response(Bun.file(path), { headers: { 'Content-Type': mimeFor(path), ...NO_CACHE } });
    },
    [`/${WORKERS_DIR}/:file`]: async (req) => {
      try {
        const entry = (await findWorkerEntries()).get(req.params.file);
        if (!entry) return new Response('not found', { status: 404 });
        return script(await buildWorkerBundle(entry, true));
      } catch (e) {
        return failure(`${req.params.file} build failed`, e);
      }
    },
  },
  // manifest.webmanifest, icons/*, and anything else in apps/web/public
  async fetch(req) {
    const file = resolveUnder(PUBLIC_DIR, new URL(req.url).pathname);
    if (file && (await isFile(file))) {
      return new Response(Bun.file(file), { headers: { 'Content-Type': mimeFor(file), ...NO_CACHE } });
    }
    return new Response('not found', { status: 404 });
  },
});

console.log(`dev server: ${server.url.href}`);

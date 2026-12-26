/**
 * Static server for `dist/` that behaves like GitHub Pages: mounted under BASE_PATH (default `/`), unknown paths are
 * 404, and NO COOP/COEP headers are sent — cross-origin isolation must come from the service worker, which is the
 * point of the local smoke test:
 *   BASE_PATH=/desk-conversations/ bun run build && BASE_PATH=/desk-conversations/ bun run serve:dist
 */
import { join } from 'node:path';
import { normalizeBasePath } from '../apps/web/src/pwa/basePath';
import { DIST, isFile, mimeFor, resolveUnder } from './lib/shell';

const base = normalizeBasePath(process.env.BASE_PATH);
const port = Number(process.env.PORT ?? 4173);

if (!(await isFile(join(DIST, 'index.html')))) {
  console.error('dist/index.html not found — run `bun run build` first');
  process.exit(1);
}

const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (base !== '/' && (url.pathname + '/' === base || url.pathname === '/')) {
      return Response.redirect(`${url.origin}${base}${url.search}`, 302);
    }
    if (!url.pathname.startsWith(base)) return new Response('Not Found', { status: 404 });
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });

    let rel = url.pathname.slice(base.length);
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = resolveUnder(DIST, `/${rel}`);
    if (!file || !(await isFile(file))) return new Response('Not Found', { status: 404 });

    const headers: Record<string, string> = { 'Content-Type': mimeFor(file) };
    // Pages serves max-age=600 on assets; sw.js must always be revalidated so updates are noticed.
    headers['Cache-Control'] = rel === 'sw.js' ? 'no-cache' : 'public, max-age=600';
    return new Response(req.method === 'HEAD' ? null : Bun.file(file), { headers });
  },
});

console.log(`serving dist/ at ${new URL(base, server.url).href}`);

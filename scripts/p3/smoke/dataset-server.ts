/** CORS static server for the synthetic dataset, used by the browser smoke (scripts/p3/smoke/README in docs/speaker-eval.md). */
import { DATASET_DIR } from '../lib/dataset';

const port = Number(process.env.PORT ?? 4174);
Bun.serve({
  port,
  async fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname);
    if (path.includes('..')) return new Response('bad path', { status: 400 });
    const file = Bun.file(`${DATASET_DIR}${path}`);
    if (!(await file.exists())) return new Response('not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    return new Response(file, { headers: { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
  },
});
console.log(`dataset on http://localhost:${port}/`);

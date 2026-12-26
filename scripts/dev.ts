/**
 * `bun run dev` → http://localhost:3000 (PORT overrides). Starts scripts/dev-server.ts with NODE_ENV=development.
 *
 * Why a launcher: Bun reads NODE_ENV when it bundles the HTML import, i.e. before any code of the importing file
 * runs. An inherited NODE_ENV=production (common in CI images and shells) would make the dev bundle pick React's
 * production jsx-dev-runtime, which has no `jsxDEV`, and the app would crash on load.
 */
const child = Bun.spawn([process.execPath, `${import.meta.dir}/dev-server.ts`], {
  env: { ...process.env, NODE_ENV: 'development' },
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
process.exit(await child.exited);

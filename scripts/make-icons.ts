/**
 * Renders the app icons with headless Chrome (no ImageMagick on the dev box):
 *   bun scripts/make-icons.ts   → apps/web/public/icons/{favicon.svg,icon-192.png,icon-512.png,icon-maskable-512.png,apple-touch-icon.png}
 * The generated files are committed; re-run only when the glyph changes.
 *
 * Glyph: a speech bubble holding three caption lines. High contrast: white bubble and navy lines on a deep-blue tile,
 * with a yellow accent bar (contrast white/navy ≈ 15:1, yellow/navy ≈ 10:1).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const OUT = join(import.meta.dir, '..', 'apps', 'web', 'public', 'icons');
const WORK = process.env.DC_ICON_WORKDIR ?? '/data/cache/dc/tmp/icons';
const PROFILE = '/data/cache/dc/chrome-icons';

const NAVY = '#0f2a4a';
const WHITE = '#ffffff';
const YELLOW = '#ffc933';

/** The glyph in a 512×512 box, centred on (256,256) and sized by `scale` (1 = ~74% of the box). */
const glyph = (scale: number): string => `
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
    <path fill="${WHITE}" d="M104 104h304a40 40 0 0 1 40 40v168a40 40 0 0 1-40 40H232l-86 74a8 8 0 0 1-13-6v-68h-29a40 40 0 0 1-40-40V144a40 40 0 0 1 40-40z"
          transform="translate(0 -10)"/>
    <g transform="translate(0 -10)" fill="${NAVY}">
      <rect x="140" y="170" width="232" height="26" rx="13"/>
      <rect x="140" y="226" width="184" height="26" rx="13"/>
      <rect x="140" y="282" width="120" height="26" rx="13" fill="${YELLOW}"/>
    </g>
  </g>`;

type Variant = { file: string; size: number; tile: 'rounded' | 'full' | 'none'; scale: number };

const svg = (v: Pick<Variant, 'tile' | 'scale'>): string => {
  const tile =
    v.tile === 'rounded'
      ? `<rect width="512" height="512" rx="112" fill="${NAVY}"/>`
      : v.tile === 'full'
        ? `<rect width="512" height="512" fill="${NAVY}"/>`
        : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${tile}${glyph(v.scale)}</svg>`;
};

// Maskable icons keep the glyph inside the central 80% safe circle; apple-touch is square (iOS rounds it).
const variants: Variant[] = [
  { file: 'icon-192.png', size: 192, tile: 'rounded', scale: 1 },
  { file: 'icon-512.png', size: 512, tile: 'rounded', scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, tile: 'full', scale: 0.78 },
  { file: 'apple-touch-icon.png', size: 180, tile: 'full', scale: 0.9 },
];

async function render(v: Variant): Promise<void> {
  const html = join(WORK, `${v.file}.html`);
  const png = join(OUT, v.file);
  await writeFile(
    html,
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}svg{display:block;width:${v.size}px;height:${v.size}px}</style>${svg(v)}`,
  );
  const proc = Bun.spawn(
    [
      CHROME,
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      '--hide-scrollbars',
      `--user-data-dir=${PROFILE}`,
      '--default-background-color=00000000',
      `--window-size=${v.size},${v.size}`,
      `--screenshot=${png}`,
      `file://${html}`,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const code = await proc.exited;
  if (code !== 0) throw new Error(`chrome exited ${code} for ${v.file}: ${await new Response(proc.stderr).text()}`);
  const head = new DataView(await Bun.file(png).slice(0, 24).arrayBuffer());
  const [w, h] = [head.getUint32(16), head.getUint32(20)];
  if (w !== v.size || h !== v.size) throw new Error(`${v.file}: rendered ${w}x${h}, expected ${v.size}x${v.size}`);
  console.log(`${v.file} ${w}x${h} ${Bun.file(png).size} B`);
}

await mkdir(OUT, { recursive: true });
await mkdir(WORK, { recursive: true });
await writeFile(join(OUT, 'favicon.svg'), `${svg({ tile: 'rounded', scale: 1 })}\n`);
for (const v of variants) await render(v);

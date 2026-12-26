/**
 * Runs YAMNet (the exact pinned ONNX model + the app's windowing, category grouping and event tracker) on real clips.
 *
 *   bun scripts/yamnet-eval.ts [--clips <dir>] [--model <yamnet.onnx>] [file.wav|.ogg …]
 *
 * Clips default to `packages/alerts/fixtures/clips.json`: freely licensed recordings from Wikimedia Commons, downloaded
 * into the cache dir (never committed — mixed CC licences; see packages/alerts/fixtures/SOURCES.md). Needs `ffmpeg`.
 * Cache dir: $DC_CACHE_DIR or $XDG_CACHE_HOME/dc-yamnet (default ~/.cache/dc-yamnet).
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';
import { SOUND_CATEGORIES, SoundEventTracker, defaultSoundSettings, type SoundEventUpdate } from '../packages/alerts/src';
import {
  YAMNET_CLASS_MAP,
  YAMNET_HOP_SAMPLES,
  YAMNET_MODEL,
  YAMNET_SAMPLE_RATE,
  YAMNET_WINDOW_SAMPLES,
  WindowAssembler,
  createYamnetInference,
  type OrtModule,
} from '../packages/alerts/src/yamnet';
import { sha256Hex } from '../packages/core/src/modelCache';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const cacheDir =
  process.env.DC_CACHE_DIR ?? join(process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? '.', '.cache'), 'dc-yamnet');
mkdirSync(cacheDir, { recursive: true });
const UA = 'deskconv-yamnet-eval/0.1 (https://github.com/lordvlad/desk-conversations)';

async function cached(url: string, file: string, sha256?: string): Promise<string> {
  const path = join(cacheDir, file);
  if (!existsSync(path)) {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    await Bun.write(path, new Uint8Array(await res.arrayBuffer()));
    await Bun.sleep(1500); // be polite to Commons
  }
  if (sha256 && (await sha256Hex(new Uint8Array(await Bun.file(path).arrayBuffer()))) !== sha256) {
    throw new Error(`${file}: SHA-256 mismatch (delete ${path} and retry)`);
  }
  return path;
}

async function decode(path: string): Promise<Float32Array> {
  const p = Bun.spawn(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', String(YAMNET_SAMPLE_RATE), '-f', 'f32le', '-'], {
    stdout: 'pipe',
  });
  const buf = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  await p.exited;
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

const modelPath = opt('--model') ?? (await cached(YAMNET_MODEL.url, 'yamnet.onnx', YAMNET_MODEL.sha256));
const classMapPath = await cached(YAMNET_CLASS_MAP.url, 'yamnet_class_map.csv', YAMNET_CLASS_MAP.sha256);
const classNames = readFileSync(classMapPath, 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((l) => /^\d+,[^,]*,(.*)$/.exec(l)?.[1]?.replace(/^"|"$/g, '') ?? '');

const ortDist = resolve(import.meta.dir, '../node_modules/onnxruntime-web/dist/');
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = `${ortDist}/`;
const inference = await createYamnetInference(ort as unknown as OrtModule, new Uint8Array(await Bun.file(modelPath).arrayBuffer()));

type Clip = { path: string; label: string; expect?: string | null };
const clips: Clip[] = [];
const explicit = args.filter((a) => !a.startsWith('--') && a !== opt('--model') && a !== opt('--clips'));
if (explicit.length > 0) for (const f of explicit) clips.push({ path: resolve(f), label: f });
else {
  const list = JSON.parse(readFileSync(resolve(import.meta.dir, '../packages/alerts/fixtures/clips.json'), 'utf8')) as {
    file: string;
    expect: string | null;
  }[];
  for (const c of list) {
    const local = opt('--clips') ? join(opt('--clips') as string, c.file) : undefined;
    const path =
      local && existsSync(local)
        ? local
        : await cached(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(c.file)}`, c.file);
    clips.push({ path, label: c.file, expect: c.expect });
  }
}

let failures = 0;
for (const clip of clips) {
  const pcm = await decode(clip.path);
  const settings = defaultSoundSettings();
  for (const c of SOUND_CATEGORIES) settings[c.id].enabled = true; // evaluate every category, not just the defaults
  const tracker = new SoundEventTracker(() => settings);
  const events: SoundEventUpdate[] = [];
  const topSum = new Float64Array(classNames.length);
  let windows = 0;
  const jobs: Promise<void>[] = [];
  const asm = new WindowAssembler((w) => {
    jobs.push(
      inference.run(w.samples).then((scores) => {
        for (let i = 0; i < scores.length; i++) topSum[i]! += scores[i]!;
        windows++;
        const endMs = (w.endSample / YAMNET_SAMPLE_RATE) * 1000;
        events.push(...tracker.push({ sourceId: 'clip', endMs, durationMs: (YAMNET_WINDOW_SAMPLES / YAMNET_SAMPLE_RATE) * 1000, scores, rms: w.rms }));
      }),
    );
  });
  // sequential inference keeps the tracker's time order
  for (let i = 0; i < pcm.length; i += 320) {
    asm.push(pcm.subarray(i, Math.min(i + 320, pcm.length)));
    await Promise.all(jobs.splice(0));
  }
  events.push(...tracker.endAll((pcm.length / YAMNET_SAMPLE_RATE) * 1000));
  const top = [...topSum.keys()]
    .sort((a, b) => topSum[b]! - topSum[a]!)
    .slice(0, 4)
    .map((i) => `${classNames[i]} ${(topSum[i]! / Math.max(1, windows)).toFixed(2)}`);
  const started = events.filter((e) => e.type === 'start');
  const ended = new Map(events.filter((e) => e.type === 'end').map((e) => [e.eventId, e]));
  const cats = started.map((e) => `${e.category}${e.sub ? `/${e.sub}` : ''}@${(e.t0 / 1000).toFixed(1)}s peak ${(ended.get(e.eventId)?.confidence ?? e.confidence).toFixed(2)}`);
  const ok = !clip.expect || started.some((e) => e.category === clip.expect);
  if (!ok) failures++;
  console.log(
    `${ok ? 'OK  ' : 'MISS'} ${clip.label} (${(pcm.length / YAMNET_SAMPLE_RATE).toFixed(1)} s, ${windows} windows)${clip.expect ? `  expect ${clip.expect}` : ''}\n     top: ${top.join(' | ')}\n     events: ${cats.join(', ') || '—'}`,
  );
}
void YAMNET_HOP_SAMPLES;
process.exit(failures > 0 ? 1 : 0);

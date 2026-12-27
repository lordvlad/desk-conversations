/**
 * Numerical check of the real audio-side analysis under Bun (ORT wasm): Silero VAD + WeSpeaker embedder on wav files.
 *
 *   bun scripts/p3/embed-check.ts [--variant fp32|int8|both] [--models-dir DIR] a.wav b.wav …
 *
 * Any audio file is accepted (ffmpeg converts to 16 kHz mono). Prints per file the speech regions and windows, the
 * pairwise cosine matrix of the per-file mean embeddings, and — files are grouped into speakers by name, with a
 * trailing `-<n>` stripped (`en-s5-1.wav`, `en-s5-2.wav` → speaker `en-s5`) — the distributions of window-level
 * cosines for same-speaker (different files) vs different-speaker pairs plus embedder timings per window.
 */
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { sha256Hex } from '@dc/core';
import {
  ANALYSIS_MODELS,
  VAD_MODEL,
  type EmbeddingWindow,
  type EmbedderVariant,
  type SpeechRegion,
} from '@dc/analysis';
import { createLocalAnalysis } from '../../packages/analysis/src/audio/localPipeline';
import { cosine, meanDirection } from '../../packages/analysis/src/vec';

const args = process.argv.slice(2);
const files: string[] = [];
let variantArg = 'fp32';
let modelsDir = '/data/cache/dc/p3/models';
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--variant') variantArg = args[++i] ?? variantArg;
  else if (a === '--models-dir') modelsDir = args[++i] ?? modelsDir;
  else files.push(a);
}
if (files.length === 0 || !['fp32', 'int8', 'both'].includes(variantArg)) {
  console.error('usage: bun scripts/p3/embed-check.ts [--variant fp32|int8|both] [--models-dir DIR] file.wav …');
  process.exit(2);
}

/** local copy (verified), downloaded from the pinned URL when missing */
async function modelBytes(spec: { url: string; sha256: string }, name: string): Promise<Uint8Array> {
  const path = join(modelsDir, name);
  let bytes = (await Bun.file(path).exists()) ? new Uint8Array(await Bun.file(path).arrayBuffer()) : undefined;
  if (!bytes) {
    console.error(`downloading ${spec.url}`);
    const res = await fetch(spec.url);
    if (!res.ok) throw new Error(`${spec.url}: HTTP ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
    await mkdir(modelsDir, { recursive: true });
    await Bun.write(path, bytes);
  }
  const got = await sha256Hex(bytes);
  if (got !== spec.sha256) throw new Error(`${name}: sha256 ${got} ≠ pinned ${spec.sha256}`);
  return bytes;
}

async function decode(file: string): Promise<Float32Array> {
  const p = Bun.spawn(['ffmpeg', '-v', 'error', '-i', file, '-ar', '16000', '-ac', '1', '-f', 'f32le', '-'], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const raw = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  if ((await p.exited) !== 0) throw new Error(`ffmpeg failed on ${file}`);
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2).slice();
}

const stats = (xs: number[]) => {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n));
  const sorted = [...xs].sort((a, b) => a - b);
  const q = (f: number) => sorted[Math.min(n - 1, Math.floor(f * n))] ?? NaN;
  return { n, mean, sd, min: sorted[0] ?? NaN, p05: q(0.05), p50: q(0.5), p95: q(0.95), max: sorted[n - 1] ?? NaN };
};
const fmt = (s: ReturnType<typeof stats>) =>
  `n=${s.n} mean=${s.mean.toFixed(3)} sd=${s.sd.toFixed(3)} min=${s.min.toFixed(3)} p05=${s.p05.toFixed(3)} p50=${s.p50.toFixed(3)} p95=${s.p95.toFixed(3)} max=${s.max.toFixed(3)}`;

const speakerOf = (file: string) => basename(file).replace(/\.[^.]+$/, '').replace(/-\d+$/, '');

type FileResult = { file: string; speaker: string; seconds: number; regions: SpeechRegion[]; windows: EmbeddingWindow[] };

const pcms = await Promise.all(files.map(decode));
const vadBytes = await modelBytes(VAD_MODEL, 'silero.onnx');
const variants: EmbedderVariant[] = variantArg === 'both' ? ['fp32', 'int8'] : [variantArg as EmbedderVariant];

for (const variant of variants) {
  const embedderBytes = await modelBytes(
    ANALYSIS_MODELS.embedder[variant],
    variant === 'fp32' ? 'wespeaker.onnx' : 'wespeaker_int8.onnx',
  );
  const tLoad = performance.now();
  const analysis = await createLocalAnalysis({ models: { vad: vadBytes, embedder: embedderBytes, variant } });
  console.log(`\n══ embedder ${variant} (provider ${analysis.provider}, dim ${analysis.embedder.dim}, loaded in ${(performance.now() - tLoad).toFixed(0)} ms)`);

  // time the embedder alone on a 1.5 s chunk (steady state)
  const probe = pcms[0]!.subarray(0, 24000);
  await analysis.embedder.embed(probe);
  const timings: number[] = [];
  for (let i = 0; i < 10; i++) {
    const t = performance.now();
    await analysis.embedder.embed(probe);
    timings.push(performance.now() - t);
  }
  console.log(`embed 1.5 s window (fbank + ORT), 10 runs: ${fmt(stats(timings))} ms`);

  const results: FileResult[] = [];
  let vadMs = 0;
  let audioMs = 0;
  for (const [i, pcm] of pcms.entries()) {
    const file = files[i]!;
    const pipeline = analysis.createPipeline(`file${i}`);
    const regions: SpeechRegion[] = [];
    const windows: EmbeddingWindow[] = [];
    pipeline.subscribe((e) => {
      if (e.type === 'region' && !e.region.open) regions.push(e.region);
      else if (e.type === 'window') windows.push(e.window);
    });
    const t = performance.now();
    for (let s = 0; s + 320 <= pcm.length; s += 320) pipeline.push(pcm.subarray(s, s + 320), s);
    await pipeline.flush();
    vadMs += performance.now() - t;
    audioMs += pcm.length / 16;
    pipeline.close();
    results.push({ file, speaker: speakerOf(file), seconds: pcm.length / 16000, regions, windows });
    console.log(
      `${basename(file)}: ${(pcm.length / 16000).toFixed(1)} s, regions ${regions.map((r) => `${(r.t0 / 1000).toFixed(2)}–${(r.t1 / 1000).toFixed(2)}`).join(' ')}; ` +
        `windows ${windows.length} (short ${windows.filter((w) => w.short).length}), mean speechRatio ${(windows.reduce((a, w) => a + w.speechRatio, 0) / Math.max(1, windows.length)).toFixed(2)}`,
    );
  }
  console.log(`pipeline (VAD + embedding, all files): ${(vadMs / 1000).toFixed(2)} s for ${(audioMs / 1000).toFixed(1)} s audio → ${(audioMs / vadMs).toFixed(1)}× real time`);

  // per-file mean embedding matrix
  const means = results.map((r) => (r.windows.length > 0 ? meanDirection(r.windows.map((w) => w.emb)) : undefined));
  const names = results.map((r) => basename(r.file).replace(/\.[^.]+$/, ''));
  const w = Math.max(...names.map((n) => n.length));
  console.log('\nper-file mean-embedding cosine matrix');
  console.log(`${''.padEnd(w)} ${names.map((_, i) => String(i).padStart(5)).join('')}`);
  names.forEach((n, i) => {
    const row = names.map((_, j) => {
      const a = means[i];
      const b = means[j];
      return a && b ? cosine(a, b).toFixed(2).padStart(5) : '    -';
    });
    console.log(`${n.padEnd(w)} ${row.join('')}  [${i}]`);
  });

  // window-level distributions
  const same: number[] = [];
  const diff: number[] = [];
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      const a = results[i]!;
      const b = results[j]!;
      const bucket = a.speaker === b.speaker ? same : diff;
      for (const x of a.windows) for (const y of b.windows) bucket.push(cosine(x.emb, y.emb));
    }
  }
  const sameFull: number[] = [];
  const diffFull: number[] = [];
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      const a = results[i]!;
      const b = results[j]!;
      const bucket = a.speaker === b.speaker ? sameFull : diffFull;
      for (const x of a.windows.filter((v) => !v.short)) for (const y of b.windows.filter((v) => !v.short)) bucket.push(cosine(x.emb, y.emb));
    }
  }
  if (same.length > 0 && diff.length > 0) {
    const s = stats(same);
    const d = stats(diff);
    let wins = 0;
    for (const x of same) for (const y of diff) wins += x > y ? 1 : x === y ? 0.5 : 0;
    console.log('\nwindow-level cosine (pairs of windows from different files)');
    console.log(`  same speaker      ${fmt(s)}`);
    console.log(`  different speaker ${fmt(d)}`);
    console.log(`  d′ = ${((s.mean - d.mean) / Math.sqrt((s.sd ** 2 + d.sd ** 2) / 2)).toFixed(2)}, AUC = ${(wins / (same.length * diff.length)).toFixed(4)}`);
    if (sameFull.length > 0 && diffFull.length > 0) {
      console.log(`  (full windows only) same ${fmt(stats(sameFull))}`);
      console.log(`  (full windows only) diff ${fmt(stats(diffFull))}`);
    }
  } else {
    console.log('\n(name files like <speaker>-<n>.wav to get same/different speaker statistics)');
  }
  await analysis.close();
}

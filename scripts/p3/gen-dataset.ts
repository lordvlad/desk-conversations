#!/usr/bin/env bun
/**
 * Synthetic speaker-separation dataset for P3 (see docs/speaker-eval.md).
 *
 *   bun scripts/p3/gen-dataset.ts                 # everything (idempotent; TTS clips are cached)
 *   bun scripts/p3/gen-dataset.ts --only en-3a,swap-de
 *   bun scripts/p3/gen-dataset.ts --clean         # delete the generated dataset first (keeps nothing)
 *
 * Needs Piper (the only TTS available) in $DC_P3_ROOT/piper, its voices in $DC_P3_ROOT/voices (default
 * /data/cache/dc/p3) and ffmpeg. Output: $DC_P3_DATASET (default /data/cache/dc/p3/dataset), NOT in git; only
 * scripts and `scripts/p3/dataset-manifest.json` are committed. Fully deterministic: Piper runs with
 * noise_scale = noise_w = 0 (bit-identical output), all sampling is seeded.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  DATASET_DIR,
  INDEX_FILE,
  SAMPLE_RATE,
  datasetPath,
  type DatasetIndex,
  type DatasetSpeaker,
  type Lang,
  type Position,
  type ScenarioSummary,
  type ScenarioTruth,
  type Utterance,
  type UtteranceKind,
} from './lib/dataset';
import { makeDeck, makeRng, rngBetween, rngPick, rngGauss, type Rng } from './lib/prng';
import { encodeWav, parseWav } from './lib/wav';
import { TEXTS } from './texts';

const P3_ROOT = process.env.DC_P3_ROOT ?? '/data/cache/dc/p3';
const PIPER_DIR = join(P3_ROOT, 'piper');
const VOICES_DIR = join(P3_ROOT, 'voices');
const PATCHED_VOICES_DIR = join(P3_ROOT, 'voices-patched');
/** bump when the rendering recipe changes so old TTS cache entries are ignored */
const TTS_VERSION = 'piper-v1-n0';
const ACTIVE_RMS_DBFS = -22;

// ───────────────────────────── speakers ─────────────────────────────

type SpeakerDef = Omit<DatasetSpeaker, 'enrollFile' | 'enrollText' | 'enrollMs' | 'seatA'>;

/**
 * 12 English LibriTTS-R speakers: picked greedily (farthest point, WeSpeaker cosine, 70 seeded random candidates
 * of the 904) so that they are mutually distinct; max pairwise cosine among them ≤ 0.51. f0 medians (Hz) are in
 * the comments to document the gender/pitch spread.
 */
const EN_SPEAKERS: SpeakerDef[] = [
  { id: 413, name: 'Ben', f0: 120, ls: 0.95 },
  { id: 18, name: 'Anna', f0: 254, ls: 1.0 },
  { id: 495, name: 'Carla', f0: 163, ls: 1.05 },
  { id: 670, name: 'David', f0: 134, ls: 0.92 },
  { id: 610, name: 'Elena', f0: 165, ls: 1.1 },
  { id: 290, name: 'Felix', f0: 219, ls: 0.98 },
  { id: 418, name: 'Greta', f0: 124, ls: 1.02 },
  { id: 416, name: 'Hugo', f0: 167, ls: 0.9 },
  { id: 599, name: 'Iris', f0: 242, ls: 1.08 },
  { id: 316, name: 'Jonas', f0: 250, ls: 0.96 },
  { id: 451, name: 'Klara', f0: 213, ls: 1.0 },
  { id: 708, name: 'Leo', f0: 229, ls: 1.04 },
].map((s) => ({
  key: `en-${s.id}`,
  name: s.name,
  lang: 'en' as const,
  voice: 'en_US-libritts_r-medium',
  piperSpeakerId: s.id,
  lengthScale: s.ls,
}));

/** The six German Piper voices (pairwise WeSpeaker cosine −0.09 … 0.36). */
const DE_SPEAKERS: SpeakerDef[] = [
  { v: 'thorsten-medium', name: 'Thorsten', ls: 1.0 },
  { v: 'eva_k-x_low', name: 'Eva', ls: 0.96 },
  { v: 'kerstin-low', name: 'Kerstin', ls: 1.04 },
  { v: 'karlsson-low', name: 'Karl', ls: 0.94 },
  { v: 'ramona-low', name: 'Ramona', ls: 1.08 },
  { v: 'pavoque-low', name: 'Pavel', ls: 1.0 },
].map((s) => ({
  key: `de-${s.v.split('-')[0]}`,
  name: s.name,
  lang: 'de' as const,
  voice: `de_DE-${s.v}`,
  lengthScale: s.ls,
}));

const SPEAKER_DEFS: SpeakerDef[] = [...EN_SPEAKERS, ...DE_SPEAKERS];

// ───────────────────────────── acoustic positions ─────────────────────────────

/** Position A: near/clean seats (enrollment + control). Seat = the talker's own mild transfer function. */
const SEATS_A = ['volume=-1dB,lowpass=f=7500', 'volume=-3dB,lowpass=f=7000,highpass=f=80', 'volume=-5dB,lowpass=f=7500,aecho=0.9:0.9:25:0.1'];
/** Position B: distance −8…−14 dB, lowpass 3.5–5 kHz, reverb (aecho). */
const SEATS_B = [
  'volume=-8dB,lowpass=f=5000,aecho=0.8:0.88:60:0.25',
  'volume=-11dB,lowpass=f=4200,aecho=0.8:0.85:90|150:0.3|0.2',
  'volume=-14dB,highpass=f=150,lowpass=f=3500,aecho=0.8:0.85:120|230:0.35|0.25',
];
/** noise (dBFS rms, whole track) per position / ambience */
const NOISE_DB = { calm: { A: -52, B: -44 }, noisy: { A: -34, B: -34 } } as const;
const TF_TAIL_MS = 600;

// ───────────────────────────── scenarios ─────────────────────────────

type ConvDef = {
  id: string;
  /** scenarios sharing a script id share utterances and timings (calm/noisy pair) */
  scriptId: string;
  lang: Lang;
  speakers: string[];
  durationS: number;
  noise: 'calm' | 'noisy';
  description: string;
};
type SwapDef = { id: string; lang: Lang; speakers: string[]; durationS: number; swapAtS: number; description: string };

const CONVS: ConvDef[] = [
  { id: 'en-3a', scriptId: 'en-3a', lang: 'en', speakers: ['en-413', 'en-18', 'en-495'], durationS: 210, noise: 'calm', description: '3 English speakers, clearly different voices (calm room)' },
  { id: 'en-3a-noisy', scriptId: 'en-3a', lang: 'en', speakers: ['en-413', 'en-18', 'en-495'], durationS: 210, noise: 'noisy', description: 'same script and speakers as en-3a with a noisy room (≈12 dB SNR, babble-like)' },
  { id: 'en-3b', scriptId: 'en-3b', lang: 'en', speakers: ['en-18', 'en-451', 'en-708'], durationS: 210, noise: 'calm', description: '3 English speakers with similar high voices (hardest English trio: pairwise cosine 0.45–0.51)' },
  { id: 'en-5', scriptId: 'en-5', lang: 'en', speakers: ['en-413', 'en-18', 'en-670', 'en-495', 'en-290'], durationS: 240, noise: 'calm', description: '5 English speakers' },
  { id: 'de-3a', scriptId: 'de-3a', lang: 'de', speakers: ['de-thorsten', 'de-eva_k', 'de-kerstin'], durationS: 210, noise: 'calm', description: '3 German speakers, clearly different voices' },
  { id: 'de-3b', scriptId: 'de-3b', lang: 'de', speakers: ['de-karlsson', 'de-pavoque', 'de-thorsten'], durationS: 210, noise: 'calm', description: '3 German speakers, three low male voices (cosine up to 0.36)' },
];
const SWAPS: SwapDef[] = [
  { id: 'swap-en', lang: 'en', speakers: ['en-413', 'en-18', 'en-495'], durationS: 330, swapAtS: 100, description: 'enrolled in position A; the room changes to position B (far, filtered, reverberant, seats permuted) at 100 s' },
  { id: 'swap-de', lang: 'de', speakers: ['de-thorsten', 'de-eva_k', 'de-kerstin'], durationS: 330, swapAtS: 100, description: 'German variant of swap-en' },
];

// ───────────────────────────── helpers ─────────────────────────────

const log = (m: string) => console.log(m);
const sha = (b: Uint8Array, alg: 'sha1' | 'sha256' = 'sha256') => createHash(alg).update(b).digest('hex');
const ms = (samples: number) => Math.round((samples * 1000) / SAMPLE_RATE);
const samplesOf = (millis: number) => Math.round((millis * SAMPLE_RATE) / 1000);

async function run(cmd: string[], opts: { stdin?: Uint8Array | string; cwd?: string; env?: Record<string, string> } = {}): Promise<{ stdout: Uint8Array; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    stdin: opts.stdin === undefined ? 'ignore' : new Blob([opts.stdin as BlobPart]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd[0]} exited ${code}: ${stderr.slice(-600)}`);
  return { stdout: new Uint8Array(stdout), stderr };
}

// ───────────────────────────── TTS (Piper) ─────────────────────────────

/** Resolves the model path; newer Piper voice configs list multi-codepoint phonemes that piper 1.2 rejects → patched copy. */
async function resolveVoice(voice: string): Promise<string> {
  const onnx = join(VOICES_DIR, `${voice}.onnx`);
  const cfg = (await Bun.file(`${onnx}.json`).json()) as { phoneme_id_map: Record<string, number[]> };
  const multi = Object.keys(cfg.phoneme_id_map).filter((k) => [...k].length > 1);
  if (multi.length === 0) return onnx;
  const patched = join(PATCHED_VOICES_DIR, `${voice}.onnx`);
  if (!(await Bun.file(`${patched}.json`).exists())) {
    await mkdir(PATCHED_VOICES_DIR, { recursive: true });
    for (const k of multi) delete cfg.phoneme_id_map[k];
    await Bun.write(`${patched}.json`, JSON.stringify(cfg));
    await symlink(onnx, patched).catch(() => undefined);
  }
  return patched;
}

const ttsPath = (s: DatasetSpeaker, text: string) =>
  datasetPath('tts', TTS_VERSION, s.voice, `${s.piperSpeakerId ?? 0}-ls${s.lengthScale}`, `${sha(new TextEncoder().encode(text), 'sha1').slice(0, 16)}.wav`);

/** Synthesises every text not yet cached (one Piper process per speaker) into 16 kHz mono wavs. */
async function ensureTts(s: DatasetSpeaker, texts: string[]): Promise<void> {
  const missing: string[] = [];
  for (const t of new Set(texts)) if (!(await Bun.file(ttsPath(s, t)).exists())) missing.push(t);
  if (missing.length === 0) return;
  const model = await resolveVoice(s.voice);
  const tmp = datasetPath('tmp', s.key);
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  const lines = missing.map((text, i) => JSON.stringify({ text, ...(s.piperSpeakerId === undefined ? {} : { speaker_id: s.piperSpeakerId }), output_file: join(tmp, `${i}.wav`) }));
  await run([join(PIPER_DIR, 'piper'), '--model', model, '--json-input', '--noise_scale', '0', '--noise_w', '0', '--length_scale', String(s.lengthScale), '-q'], {
    stdin: `${lines.join('\n')}\n`,
    cwd: PIPER_DIR,
    env: { LD_LIBRARY_PATH: PIPER_DIR },
  });
  for (let i = 0; i < missing.length; i++) {
    const out = ttsPath(s, missing[i]!);
    await mkdir(dirname(out), { recursive: true });
    await run(['ffmpeg', '-y', '-loglevel', 'error', '-i', join(tmp, `${i}.wav`), '-ar', String(SAMPLE_RATE), '-ac', '1', '-sample_fmt', 's16', out]);
  }
  await rm(tmp, { recursive: true, force: true });
  log(`  tts ${s.key}: ${missing.length} new clip(s)`);
}

const clipCache = new Map<string, Float32Array>();

/** Trimmed (leading/trailing silence removed), level-normalised clip: active speech rms = −22 dBFS at the "mouth". */
async function getClip(s: DatasetSpeaker, text: string): Promise<Float32Array> {
  const path = ttsPath(s, text);
  const hit = clipCache.get(path);
  if (hit) return hit;
  const raw = parseWav(new Uint8Array(await Bun.file(path).arrayBuffer()));
  if (raw.sampleRate !== SAMPLE_RATE) throw new Error(`${path}: expected ${SAMPLE_RATE} Hz`);
  const x = raw.samples;
  const block = 160;
  const blockRms = (b: number) => {
    let e = 0;
    for (let i = b * block; i < Math.min(x.length, (b + 1) * block); i++) e += x[i]! * x[i]!;
    return Math.sqrt(e / block);
  };
  const nBlocks = Math.floor(x.length / block);
  const thr = 10 ** (-45 / 20);
  let first = 0;
  while (first < nBlocks && blockRms(first) < thr) first++;
  let last = nBlocks - 1;
  while (last > first && blockRms(last) < thr) last--;
  if (first >= last) throw new Error(`${path}: silent clip`);
  const trimmed = x.slice(first * block, (last + 1) * block);
  let e = 0;
  let n = 0;
  for (let b = 0; b + block <= trimmed.length; b += block) {
    let be = 0;
    for (let i = b; i < b + block; i++) be += trimmed[i]! * trimmed[i]!;
    if (Math.sqrt(be / block) > thr) {
      e += be;
      n += block;
    }
  }
  const gain = 10 ** (ACTIVE_RMS_DBFS / 20) / Math.sqrt(e / Math.max(1, n));
  for (let i = 0; i < trimmed.length; i++) trimmed[i]! *= gain;
  clipCache.set(path, trimmed);
  return trimmed;
}

// ───────────────────────────── dialogue planning ─────────────────────────────

type Turn = { speaker: string; text: string; kind: UtteranceKind; gapMs: number; overlap?: boolean };

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
/** TTS ≈ 0.25 s/word (+ onset); calibrated against the generated clips */
const estimateMs = (t: Turn) => t.gapMs + 150 + words(t.text) * 255;

const NEXT_KIND: Record<string, [UtteranceKind, number][]> = {
  start: [['question', 0.5], ['statement', 0.5]],
  question: [['answer', 0.7], ['short', 0.12], ['statement', 0.18]],
  statement: [['question', 0.25], ['statement', 0.33], ['interjection', 0.27], ['short', 0.15]],
  answer: [['statement', 0.3], ['interjection', 0.3], ['question', 0.25], ['short', 0.15]],
  short: [['statement', 0.45], ['question', 0.35], ['interjection', 0.1], ['short', 0.1]],
  interjection: [['statement', 0.45], ['question', 0.35], ['interjection', 0.1], ['short', 0.1]],
};

function pickWeighted<T>(rng: Rng, items: [T, number][]): T {
  let r = rng() * items.reduce((a, [, w]) => a + w, 0);
  for (const [v, w] of items) {
    r -= w;
    if (r <= 0) return v;
  }
  return items[items.length - 1]![0];
}

function planScript(scriptId: string, lang: Lang, speakers: string[], targetS: number): Turn[] {
  const rng = makeRng(`p3:${scriptId}`);
  const pool = TEXTS[lang];
  const deck = {
    question: makeDeck(pool.questions, rng),
    statement: makeDeck(pool.statements, rng),
    answer: makeDeck(pool.answers, rng),
    short: makeDeck(pool.shorts, rng),
    interjection: makeDeck(pool.interjections, rng),
  } satisfies Record<UtteranceKind, () => string>;
  const weight = speakers.map(() => 0.7 + 0.7 * rng());
  const turns: Turn[] = [];
  let estimate = 0;
  while (estimate < targetS * 1000) {
    const prev = turns[turns.length - 1];
    let kind = pickWeighted(rng, NEXT_KIND[prev?.kind ?? 'start']!);
    let speaker: string;
    if (prev && (prev.kind === 'statement' || prev.kind === 'answer') && rng() < 0.07) {
      speaker = prev.speaker; // the same person goes on after a pause (a new sentence)
      kind = 'statement';
    } else {
      const cands = speakers.map((s, i) => [s, weight[i]!] as [string, number]).filter(([s]) => s !== prev?.speaker);
      speaker = pickWeighted(rng, cands);
    }
    const quickTurn = kind === 'short' || kind === 'interjection';
    const gapMs = Math.round(prev ? (speaker === prev.speaker ? rngBetween(rng, 500, 1100) : quickTurn ? rngBetween(rng, 200, 650) : rngBetween(rng, 300, 1200)) : 0);
    const turn: Turn = { speaker, text: deck[kind](), kind, gapMs };
    turns.push(turn);
    estimate += estimateMs(turn);
  }
  // the one scripted ~0.5 s overlap: an interjection over the tail of a long turn, ~35 % into the dialogue
  for (let i = Math.floor(turns.length * 0.35); i < turns.length; i++) {
    const prev = turns[i - 1]!;
    if ((prev.kind === 'statement' || prev.kind === 'answer') && words(prev.text) >= 12) {
      const speaker = rngPick(rng, speakers.filter((s) => s !== prev.speaker));
      turns[i] = { speaker, text: deck.interjection(), kind: 'interjection', gapMs: 0, overlap: true };
      break;
    }
  }
  return turns;
}

type Placed = { turn: Turn; spk: DatasetSpeaker; clip: Float32Array; startSample: number };

function layout(turns: Turn[], spkByKey: Map<string, DatasetSpeaker>, clips: Float32Array[]): { placed: Placed[]; totalSamples: number } {
  const placed: Placed[] = [];
  let prevStart = 0;
  let prevEnd = samplesOf(500);
  turns.forEach((turn, i) => {
    const clip = clips[i]!;
    let start: number;
    if (i === 0) start = prevEnd;
    else if (turn.overlap) start = Math.max(prevStart + samplesOf(1500), prevEnd - samplesOf(500));
    else start = prevEnd + samplesOf(turn.gapMs);
    placed.push({ turn, spk: spkByKey.get(turn.speaker)!, clip, startSample: start });
    prevStart = start;
    prevEnd = Math.max(prevEnd, start + clip.length);
  });
  return { placed, totalSamples: prevEnd + samplesOf(1500) };
}

// ───────────────────────────── rendering ─────────────────────────────

/** Runs a mono float32 buffer through an ffmpeg audio filter chain (a reverb tail of TF_TAIL_MS is kept). */
async function applyTf(x: Float32Array, filter: string): Promise<Float32Array> {
  const padded = new Float32Array(x.length + samplesOf(TF_TAIL_MS));
  padded.set(x);
  const { stdout } = await run(
    ['ffmpeg', '-loglevel', 'error', '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0', '-af', filter, '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '1', 'pipe:1'],
    { stdin: new Uint8Array(padded.buffer) },
  );
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
}

/** Unit-rms coloured noise: calm = pink-ish room tone, noisy = low-passed babble-like rumble + hiss with slow level swell. */
function makeNoise(n: number, rng: Rng, kind: 'calm' | 'noisy'): Float32Array {
  const out = new Float32Array(n);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let brown = 0;
  for (let i = 0; i < n; i++) {
    const w = rngGauss(rng);
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    const pink = b0 + b1 + b2 + w * 0.1848;
    if (kind === 'calm') out[i] = pink;
    else {
      brown = 0.985 * brown + 0.17 * w;
      const swell = 1 + 0.35 * Math.sin((2 * Math.PI * 0.35 * i) / SAMPLE_RATE) + 0.2 * Math.sin((2 * Math.PI * 1.9 * i) / SAMPLE_RATE + 1);
      out[i] = swell * (0.55 * pink + 1.4 * brown + 0.12 * w);
    }
  }
  let e = 0;
  for (let i = 0; i < n; i++) e += out[i]! * out[i]!;
  const g = 1 / Math.sqrt(e / n);
  for (let i = 0; i < n; i++) out[i]! *= g;
  return out;
}

type RenderOpts = {
  /** which acoustic position each placed utterance is rendered in */
  regime: (p: Placed) => Position;
  seatB: (speakerKey: string) => number;
  noise: 'calm' | 'noisy';
  /** sample at which the noise level switches from position A to B (swap renders) */
  noiseSwitch?: { atSample: number };
  noiseSeed: string;
};

async function render(placed: Placed[], totalSamples: number, o: RenderOpts): Promise<Float32Array> {
  const channels = new Map<string, { spk: DatasetSpeaker; pos: Position; buf: Float32Array }>();
  for (const p of placed) {
    const pos = o.regime(p);
    const id = `${p.spk.key}|${pos}`;
    let ch = channels.get(id);
    if (!ch) {
      ch = { spk: p.spk, pos, buf: new Float32Array(totalSamples) };
      channels.set(id, ch);
    }
    ch.buf.set(p.clip, p.startSample);
  }
  const mix = new Float32Array(totalSamples);
  for (const ch of channels.values()) {
    const filter = ch.pos === 'A' ? SEATS_A[ch.spk.seatA]! : SEATS_B[o.seatB(ch.spk.key)]!;
    const y = await applyTf(ch.buf, filter);
    for (let i = 0; i < totalSamples; i++) mix[i]! += y[i] ?? 0;
  }
  addNoise(mix, o);
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) peak = Math.max(peak, Math.abs(mix[i]!));
  if (peak > 0.95) for (let i = 0; i < totalSamples; i++) mix[i]! *= 0.95 / peak;
  return mix;
}

function addNoise(mix: Float32Array, o: Pick<RenderOpts, 'noise' | 'noiseSwitch' | 'noiseSeed'>): void {
  const n = makeNoise(mix.length, makeRng(`noise:${o.noiseSeed}`), o.noise);
  const db = NOISE_DB[o.noise];
  const gA = 10 ** (db.A / 20);
  const gB = 10 ** (db.B / 20);
  const sw = o.noiseSwitch?.atSample;
  const fade = samplesOf(500);
  for (let i = 0; i < mix.length; i++) {
    let g = gA;
    if (sw !== undefined) {
      const f = Math.min(1, Math.max(0, (i - sw) / fade));
      g = gA + (gB - gA) * f;
    }
    mix[i]! += g * n[i]!;
  }
}

// ───────────────────────────── generation ─────────────────────────────

const hashes: Record<string, string> = {};

async function writeAudio(rel: string, samples: Float32Array): Promise<void> {
  const bytes = encodeWav(samples, SAMPLE_RATE);
  await Bun.write(datasetPath(rel), bytes);
  hashes[rel] = sha(bytes).slice(0, 16);
}

/** speakers[i] in `speakers` of a trio get the B seat (i + 1) % 3: the acoustic positions are permuted vs. enrollment */
const swapSeatB = (speakers: string[]): Record<string, number> => Object.fromEntries(speakers.map((k, i) => [k, (i + 1) % 3]));

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? new Set(args[args.indexOf('--only') + 1]!.split(',')) : undefined;
  if (args.includes('--clean')) {
    log(`removing ${DATASET_DIR}`);
    await rm(DATASET_DIR, { recursive: true, force: true });
  }
  await mkdir(DATASET_DIR, { recursive: true });
  const t0 = Date.now();

  // seat assignment in position A: index within language list mod 3 (enrollment is rendered at the speaker's seat)
  const speakers: DatasetSpeaker[] = SPEAKER_DEFS.map((d, i) => ({
    ...d,
    seatA: (d.lang === 'en' ? i : i - EN_SPEAKERS.length) % 3,
    enrollFile: `enroll/${d.lang}/${d.key}.wav`,
    enrollText: '',
    enrollMs: 0,
  }));
  const spkByKey = new Map(speakers.map((s) => [s.key, s]));
  const convs = CONVS.filter((c) => !only || only.has(c.id));
  const swaps = SWAPS.filter((c) => !only || only.has(c.id));

  // ── phase 1: plan scripts, collect every text per speaker, synthesise
  const scripts = new Map<string, Turn[]>();
  const scriptOf = (id: string, lang: Lang, spk: string[], dur: number) => {
    if (!scripts.has(id)) scripts.set(id, planScript(id, lang, spk, dur));
    return scripts.get(id)!;
  };
  const need = new Map<string, Set<string>>();
  const want = (spk: string, text: string) => {
    if (!need.has(spk)) need.set(spk, new Set());
    need.get(spk)!.add(text);
  };
  for (const c of convs) for (const t of scriptOf(c.scriptId, c.lang, c.speakers, c.durationS)) want(t.speaker, t.text);
  for (const c of swaps) for (const t of scriptOf(c.id, c.lang, c.speakers, c.durationS)) want(t.speaker, t.text);
  // enrollment candidates (4 sentences each, starting at a speaker-specific offset) and quick-round candidates (swap speakers)
  const enrollCandidates = (s: DatasetSpeaker) => {
    const pool = TEXTS[s.lang].enroll;
    const off = (speakers.filter((x) => x.lang === s.lang).findIndex((x) => x.key === s.key) * 3) % pool.length;
    return [0, 1, 2, 3].map((k) => pool[(off + k) % pool.length]!);
  };
  const quickCandidates = (s: DatasetSpeaker, order: number) => {
    const pool = TEXTS[s.lang].quick;
    return [0, 1, 2, 3, 4].map((k) => pool[(order * 2 + k) % pool.length]!);
  };
  const enrollKeys = new Set<string>();
  for (const c of [...convs, ...swaps]) c.speakers.forEach((k) => enrollKeys.add(k));
  if (!only) speakers.forEach((s) => enrollKeys.add(s.key));
  for (const k of enrollKeys) enrollCandidates(spkByKey.get(k)!).forEach((t) => want(k, t));
  for (const c of swaps) c.speakers.forEach((k, i) => quickCandidates(spkByKey.get(k)!, i).forEach((t) => want(k, t)));
  log(`synthesising (${[...need.values()].reduce((a, s) => a + s.size, 0)} texts, ${need.size} speakers)`);
  for (const [k, texts] of need) await ensureTts(spkByKey.get(k)!, [...texts]);

  // ── phase 2: enrollment clips (position A, own seat, calm room)
  log('enrollment clips');
  for (const k of enrollKeys) {
    const s = spkByKey.get(k)!;
    const parts: Float32Array[] = [];
    const used: string[] = [];
    let len = 0;
    for (const text of enrollCandidates(s)) {
      parts.push(await getClip(s, text));
      used.push(text);
      len += parts[parts.length - 1]!.length + samplesOf(250);
      if (len >= samplesOf(7500)) break;
    }
    const total = samplesOf(400) + len + samplesOf(400);
    const buf = new Float32Array(total);
    let pos = samplesOf(400);
    for (const p of parts) {
      buf.set(p, pos);
      pos += p.length + samplesOf(250);
    }
    const y = await applyTf(buf, SEATS_A[s.seatA]!);
    const clean = y.slice(0, total);
    addNoise(clean, { noise: 'calm', noiseSeed: `enroll:${s.key}` });
    // positions: noise level A only
    s.enrollText = used.join(' ');
    s.enrollMs = ms(total);
    await writeAudio(s.enrollFile, clean);
    log(`  ${s.key} ${s.name}: ${(s.enrollMs / 1000).toFixed(1)} s`);
  }

  // ── phase 3: conversations
  const summaries: ScenarioSummary[] = [];
  const addSummary = (t: ScenarioTruth, truthFile: string) =>
    summaries.push({ id: t.id, kind: t.kind, lang: t.lang, noise: t.noise, speakers: t.speakers, durationMs: t.durationMs, utterances: t.utterances.length, truthFile, swapAtMs: t.swapAtMs });

  const utterancesOf = (placed: Placed[]): Utterance[] =>
    placed.map((p, i) => ({
      i,
      speaker: p.spk.key,
      text: p.turn.text,
      kind: p.turn.kind,
      t0: ms(p.startSample),
      t1: ms(p.startSample + p.clip.length),
      ...(p.turn.overlap ? { overlap: true } : {}),
    }));
  const placeScript = async (id: string) => {
    const turns = scripts.get(id)!;
    const clips = await Promise.all(turns.map((t) => getClip(spkByKey.get(t.speaker)!, t.text)));
    return layout(turns, spkByKey, clips);
  };

  for (const c of convs) {
    log(`conversation ${c.id}`);
    const { placed, totalSamples } = await placeScript(c.scriptId);
    const mix = await render(placed, totalSamples, { regime: () => 'A', seatB: () => 0, noise: c.noise, noiseSeed: c.id });
    await writeAudio(`conversations/${c.id}.wav`, mix);
    const truth: ScenarioTruth = {
      id: c.id,
      kind: 'conversation',
      lang: c.lang,
      description: c.description,
      noise: c.noise,
      speakers: c.speakers,
      durationMs: ms(totalSamples),
      files: { main: `conversations/${c.id}.wav` },
      utterances: utterancesOf(placed),
    };
    await Bun.write(datasetPath('scenarios', `${c.id}.json`), JSON.stringify(truth, null, 1));
    addSummary(truth, `scenarios/${c.id}.json`);
    log(`  ${(truth.durationMs / 1000).toFixed(1)} s, ${truth.utterances.length} utterances`);
  }

  // ── phase 4: swapped-mic scenarios (control A, A→B at swapAt, all-B) + quick-round clips recorded in position B
  for (const c of swaps) {
    log(`swap ${c.id}`);
    const { placed, totalSamples } = await placeScript(c.id);
    const seatB = swapSeatB(c.speakers);
    const swapAtSample = samplesOf(c.swapAtS * 1000);
    const common = { seatB: (k: string) => seatB[k]!, noise: 'calm' as const, noiseSeed: c.id };
    const control = await render(placed, totalSamples, { ...common, regime: () => 'A' });
    const swapped = await render(placed, totalSamples, { ...common, regime: (p) => (p.startSample >= swapAtSample ? 'B' : 'A'), noiseSwitch: { atSample: swapAtSample } });
    const allB = await render(placed, totalSamples, { ...common, regime: () => 'B', noiseSwitch: { atSample: 0 } });
    await writeAudio(`swap/${c.id}-A.wav`, control);
    await writeAudio(`swap/${c.id}-AB.wav`, swapped);
    await writeAudio(`swap/${c.id}-B.wav`, allB);

    const quick: NonNullable<ScenarioTruth['quick']> = {};
    for (const [i, k] of c.speakers.entries()) {
      const s = spkByKey.get(k)!;
      const parts: Float32Array[] = [];
      const used: string[] = [];
      let len = 0;
      for (const text of quickCandidates(s, i)) {
        parts.push(await getClip(s, text));
        used.push(text);
        len += parts[parts.length - 1]!.length + samplesOf(300);
        if (len >= samplesOf(8000)) break;
      }
      const total = samplesOf(400) + len + samplesOf(400);
      const buf = new Float32Array(total);
      let pos = samplesOf(400);
      for (const p of parts) {
        buf.set(p, pos);
        pos += p.length + samplesOf(300);
      }
      const y = (await applyTf(buf, SEATS_B[seatB[k]!]!)).slice(0, total);
      addNoise(y, { noise: 'calm', noiseSwitch: { atSample: 0 }, noiseSeed: `quick:${c.id}:${k}` });
      const file = `swap/quick/${c.id}/${k}.wav`;
      await writeAudio(file, y);
      quick[k] = { file, text: used.join(' '), ms: ms(total) };
    }
    const truth: ScenarioTruth = {
      id: c.id,
      kind: 'swap',
      lang: c.lang,
      description: c.description,
      noise: 'calm',
      speakers: c.speakers,
      durationMs: ms(totalSamples),
      files: { main: `swap/${c.id}-A.wav`, swapped: `swap/${c.id}-AB.wav`, positionB: `swap/${c.id}-B.wav` },
      utterances: utterancesOf(placed),
      swapAtMs: c.swapAtS * 1000,
      seatB,
      quick,
    };
    await Bun.write(datasetPath('scenarios', `${c.id}.json`), JSON.stringify(truth, null, 1));
    addSummary(truth, `scenarios/${c.id}.json`);
    log(`  ${(truth.durationMs / 1000).toFixed(1)} s, ${truth.utterances.length} utterances, swap at ${c.swapAtS} s`);
  }

  // ── index + committed manifest (merge with a previous partial run so --only does not drop other scenarios)
  const indexPath = datasetPath(INDEX_FILE);
  const prev: DatasetIndex | undefined = (await Bun.file(indexPath).exists()) ? ((await Bun.file(indexPath).json()) as DatasetIndex) : undefined;
  const mergedScenarios = [...(prev?.scenarios.filter((s) => !summaries.some((n) => n.id === s.id)) ?? []), ...summaries];
  const mergedSpeakers = speakers.filter((s) => s.enrollMs > 0 || prev?.speakers.some((p) => p.key === s.key));
  for (const s of mergedSpeakers) if (s.enrollMs === 0) Object.assign(s, prev!.speakers.find((p) => p.key === s.key)!);
  const index: DatasetIndex = {
    version: 1,
    sampleRate: SAMPLE_RATE,
    tts: `${TTS_VERSION} (Piper 2023.11.14, noise_scale=0, noise_w=0)`,
    speakers: mergedSpeakers,
    scenarios: mergedScenarios.sort((a, b) => a.id.localeCompare(b.id)),
    hashes: { ...(prev?.hashes ?? {}), ...hashes },
  };
  const json = JSON.stringify(index, null, 1);
  await Bun.write(indexPath, json);
  if (!only) await Bun.write(new URL('./dataset-manifest.json', import.meta.url), json);

  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else bytes += Bun.file(p).size;
    }
  };
  await walk(DATASET_DIR);
  log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s; dataset ${DATASET_DIR}: ${(bytes / 1e6).toFixed(0)} MB (incl. TTS cache)`);
}

await main();

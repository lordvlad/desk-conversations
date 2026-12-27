#!/usr/bin/env bun
/**
 * Offline end-to-end evaluation of the P3 speaker-separation stack (docs/speaker-eval.md).
 *
 *   bun scripts/p3/eval.ts [--minutes N] [--scenario a,b] [--int8] [--out FILE] [--no-report]
 *
 * Runs the REAL stack on the synthetic dataset (scripts/p3/gen-dataset.ts), no mocks:
 *   audio (20 ms frames) → `createLocalAnalysis().createPipeline()` (Silero VAD → speech regions → 1.5 s WeSpeaker windows,
 *   ONNX models under onnxruntime-web/wasm in Bun) → `FusionEngine` ← segments from the engine simulator (sim-engine.ts,
 *   Web-Speech-like / cloud-like / cloud + provider labels) in arrival order → `RetrainMonitor` (clock = scenario time)
 *   → quick round (`QuickRoundController`, the very class the web runtime uses) on the swapped-mic scenarios.
 *
 * The audio pipeline does not depend on the engine profile, so each audio file goes through VAD + embedder ONCE while every
 * emitted event is tagged with the audio position (ms) that had been pushed when it was delivered (the pipeline is
 * `settle`d after every 20 ms frame). Replaying those events into the fusion engine up to each segment's arrival time and
 * then calling `attribute` is exactly what the web runtime sees after `settle(t1)`.
 *
 * Output: markdown + a JSON summary on stdout; the same markdown goes to docs/speaker-eval-report.md for full runs
 * (partial runs: only with `--out`). Exit code is always 0; PASS/FAIL lines compare against the targets.
 */
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { sha256Hex } from '@dc/core';
import {
  ANALYSIS_MODELS,
  DEFAULT_REGION_CONFIG,
  DEFAULT_WINDOW_CONFIG,
  QualityTracker,
  VAD_MODEL,
  buildProfileFromEmbeddings,
  cosine,
  createFusionEngine,
  createRetrainMonitor,
  type CertaintyState,
  type EmbedderVariant,
  type EnrolledSpeaker,
  type FusionEngineApi,
  type PipelineEvent,
  type RegionConfig,
  type WindowConfig,
  type RetrainMonitorApi,
  type Suggestion,
  type VoiceFrame,
} from '@dc/analysis';
import { createLocalAnalysis, type LocalAnalysis } from '../../packages/analysis/src/audio/localPipeline';
import { QuickRoundController } from '../../apps/web/src/features/speakers/quickRound';
import {
  datasetPath,
  DATASET_DIR,
  INDEX_FILE,
  type DatasetIndex,
  type DatasetSpeaker,
  type ScenarioTruth,
  type Utterance,
} from './lib/dataset';
import { readWav } from './lib/wav';
import { ENGINE_PROFILES, simulateEngine, type EngineProfile, type SimEvent } from './sim-engine';

// ───────────────────────────── CLI ─────────────────────────────

const args = process.argv.slice(2);
let minutes: number | undefined;
let only: string[] | undefined;
let variant: EmbedderVariant = 'fp32';
let outFile: string | undefined;
let noReport = false;
let useCache = true;
/** the monitor stayed quiet after the swap: a user who sees bad captions starts the quick round this long after the swap */
let manualRoundDelayMs = 20_000;
let dumpFile: string | undefined;
const regionOverrides: Partial<RegionConfig> = {};
const windowOverrides: Partial<WindowConfig> = {};
let cacheDir = process.env.DC_P3_EVAL_CACHE ?? join(dirname(DATASET_DIR), 'eval-cache');
let modelsDir = process.env.DC_P3_MODELS ?? '/data/cache/dc/p3/models';
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--minutes') minutes = Number(args[++i]);
  else if (a === '--scenario') only = (args[++i] ?? '').split(',').filter(Boolean);
  else if (a === '--int8') variant = 'int8';
  else if (a === '--out') outFile = args[++i];
  else if (a === '--no-report') noReport = true;
  else if (a === '--no-cache') useCache = false;
  else if (a === '--round-delay') manualRoundDelayMs = Number(args[++i]) * 1000;
  else if (a === '--cache-dir') cacheDir = args[++i] ?? cacheDir;
  else if (a === '--dump') dumpFile = args[++i];
  else if (a === '--close-silence-ms') regionOverrides.closeSilenceMs = Number(args[++i]);
  else if (a === '--min-speech-ms') regionOverrides.minSpeechMs = Number(args[++i]);
  else if (a === '--window-ms') windowOverrides.windowMs = Number(args[++i]);
  else if (a === '--hop-ms') windowOverrides.hopMs = Number(args[++i]);
  else if (a === '--min-window-ms') windowOverrides.minWindowMs = Number(args[++i]);
  else if (a === '--min-tail-ms') windowOverrides.minTailMs = Number(args[++i]);
  else if (a === '--models-dir') modelsDir = args[++i] ?? modelsDir;
  else {
    console.error(`unknown argument ${a}\nusage: bun scripts/p3/eval.ts [--minutes N] [--scenario a,b] [--int8] [--out FILE] [--no-report] [--no-cache] [--cache-dir DIR] [--dump FILE] [--round-delay S]`);
    process.exit(0);
  }
}
if (minutes !== undefined && !(minutes > 0)) {
  console.error('--minutes needs a positive number');
  process.exit(0);
}
const limitMs = minutes !== undefined ? minutes * 60_000 : Infinity;
const partial = minutes !== undefined || only !== undefined;

const log = (m: string) => console.error(`[eval] ${m}`);

// ───────────────────────────── targets ─────────────────────────────

const TARGET_TURN_ACC = 0.9;
const TARGET_AFTER_ROUND_ACC = 0.85;
/** the 3-person scripted set of the P3 exit criterion: calm, 3 speakers (EN + DE) */
const THREE_PERSON_SET = ['en-3a', 'de-3a', 'en-3b', 'de-3b'];
const SOURCE = 'mic';
const FRAME_SAMPLES = 320; // 20 ms @ 16 kHz

// ───────────────────────────── models / pipeline recording ─────────────────────────────

async function modelBytes(spec: { url: string; sha256: string }, name: string): Promise<Uint8Array> {
  const path = join(modelsDir, name);
  let bytes = (await Bun.file(path).exists()) ? new Uint8Array(await Bun.file(path).arrayBuffer()) : undefined;
  if (!bytes) {
    log(`downloading ${spec.url}`);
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

/** an analysis event tagged with the audio position (ms) that had been pushed when it was delivered */
type Rec = { at: number; ev: PipelineEvent };

let analysis: LocalAnalysis;
let pipelineErrors = 0;
let audioMsProcessed = 0;
let pipelineWallMs = 0;
const recCache = new Map<string, Promise<Rec[]>>();

/** pushes `pcm` through a fresh pipeline in 20 ms frames, settling after every frame, and records all events */
async function recordPipeline(sourceId: string, pcm: Float32Array): Promise<Rec[]> {
  const t0 = performance.now();
  const pipeline = analysis.createPipeline(sourceId, {
    regions: regionOverrides,
    windows: windowOverrides,
    onError: (e) => {
      pipelineErrors++;
      console.error(`[eval] pipeline ${sourceId} error`, e);
    },
  });
  const out: Rec[] = [];
  let at = 0;
  pipeline.subscribe((ev) => out.push({ at, ev }));
  for (let s = 0; s < pcm.length; s += FRAME_SAMPLES) {
    const frame = pcm.subarray(s, Math.min(pcm.length, s + FRAME_SAMPLES));
    pipeline.push(frame, s);
    at = (s + frame.length) / 16;
    await pipeline.settle(at, 120_000);
  }
  await pipeline.flush();
  pipeline.close();
  audioMsProcessed += pcm.length / 16;
  pipelineWallMs += performance.now() - t0;
  return out;
}

/** pipeline recordings are cached on disk, keyed by audio + model bytes + the audio-side source code (so edits invalidate) */
let cacheSalt = '';
async function computeCacheSalt(modelShas: string[]): Promise<string> {
  const dir = join(dirname(import.meta.dir), '..', 'packages', 'analysis', 'src', 'audio');
  const h = new Bun.CryptoHasher('sha256');
  h.update(modelShas.join(','));
  for (const f of (await readdir(dir)).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts')).sort()) {
    h.update(f);
    h.update(await Bun.file(join(dir, f)).arrayBuffer());
  }
  return h.digest('hex');
}

function recordedFile(sourceId: string, relFile: string, maxMs: number): Promise<Rec[]> {
  const key = `${sourceId}|${relFile}|${maxMs}`;
  let p = recCache.get(key);
  if (!p) {
    p = (async () => {
      const file = Bun.file(datasetPath(relFile));
      const h = new Bun.CryptoHasher('sha256');
      h.update(`${cacheSalt}|${sourceId}|${relFile}|${maxMs}|${file.size}|${file.lastModified}|${FRAME_SAMPLES}|${JSON.stringify([regionOverrides, windowOverrides])}`);
      const cacheFile = join(cacheDir, `${h.digest('hex').slice(0, 24)}.v8`);
      if (useCache && (await Bun.file(cacheFile).exists())) {
        log(`cached  ${relFile}`);
        return deserialize(Buffer.from(await Bun.file(cacheFile).arrayBuffer())) as Rec[];
      }
      const wav = await readWav(datasetPath(relFile));
      if (wav.sampleRate !== 16000) throw new Error(`${relFile}: expected 16 kHz`);
      const pcm = Number.isFinite(maxMs) ? wav.samples.subarray(0, Math.floor((maxMs / 1000) * 16000)) : wav.samples;
      log(`pipeline ${relFile} (${(pcm.length / 16000).toFixed(1)} s)`);
      const recs = await recordPipeline(sourceId, pcm);
      if (useCache) {
        await mkdir(cacheDir, { recursive: true });
        await Bun.write(cacheFile, serialize(recs));
      }
      return recs;
    })();
    recCache.set(key, p);
  }
  return p;
}

// ───────────────────────────── enrollment ─────────────────────────────

type Enrolled = EnrolledSpeaker & { cleanWindows: number };
const enrollCache = new Map<string, Promise<Enrolled>>();

/** the enrollment recorder's path (QualityTracker-gated clean windows → buildProfileFromEmbeddings) */
function enroll(sp: DatasetSpeaker): Promise<Enrolled> {
  let p = enrollCache.get(sp.key);
  if (!p) {
    p = (async () => {
      const recs = await recordedFile(`enroll-${sp.key}`, sp.enrollFile, Infinity);
      const tracker = new QualityTracker();
      const embs: Float32Array[] = [];
      for (const { ev } of recs) {
        if (ev.type === 'frame') tracker.feedFrame(ev.frame);
        else if (ev.type === 'window') {
          const before = tracker.feedback().cleanMs;
          if (tracker.feedWindow(ev.window).cleanMs > before) embs.push(ev.window.emb);
        }
      }
      if (embs.length < 3) throw new Error(`enrollment of ${sp.key}: only ${embs.length} clean windows`);
      const prof = buildProfileFromEmbeddings(embs, 24);
      return { speakerId: sp.key, name: sp.name, centroid: prof.centroid, samples: prof.samples, cleanWindows: embs.length };
    })();
    enrollCache.set(sp.key, p);
  }
  return p;
}

// ───────────────────────────── one replayed run ─────────────────────────────

type Scored = {
  id: string;
  utteranceIndex: number;
  /** ground truth: speaker of the utterance with max time overlap with the segment's true speech span */
  truth: string;
  /** attributed speaker id; undefined = abstained (low state / unknown bubble) */
  pred: string | undefined;
  /** the top candidate even when abstained */
  top: string;
  state: CertaintyState;
  p1: number;
  margin: number;
  arrivalMs: number;
  trueT0: number;
  trueT1: number;
  /** diagnostics (`--dump`) */
  text: string;
  windows: number;
  cands: { id: string; p: number }[];
};

type SuggestionLog = { at: number; trigger: string; cause: string; speakerIds: string[]; lowRate: number; recommendQr: boolean; answer: string };

type RoundLog = {
  startMs: number;
  /** `suggestion`: the monitor's suggestion was answered "Now"; `manual`: the monitor never suggested, the user started the round */
  trigger: 'suggestion' | 'manual';
  requested: string[];
  done: string[];
  skipped: string[];
  /** forced windows credited per person */
  windows: Record<string, number>;
  speechMs: Record<string, number>;
};

type RunResult = {
  scored: Scored[];
  suggestions: SuggestionLog[];
  round?: RoundLog;
  speakers: { id: string; kind: string; speechMs: number; segments: number }[];
  createdClusters: number;
  /** highest rolling lowRate (≥ 10 finals in the window) before / after `swapAtMs` (swap scenarios) */
  peakLowRate: { pre: number; post: number };
};

type QuickClips = Map<string, Rec[]>;

type RunOpts = {
  truth: ScenarioTruth;
  recs: Rec[];
  events: readonly SimEvent[];
  enrolled?: readonly EnrolledSpeaker[];
  /** answer the first post-swap suggestion with "Now" and run the quick round with these clips; otherwise dismiss every suggestion */
  round?: QuickClips;
};

const truthOf = (utts: readonly Utterance[], t0: number, t1: number): { speaker: string; index: number } => {
  let best: Utterance | undefined;
  let bestOv = -Infinity;
  for (const u of utts) {
    const ov = Math.min(t1, u.t1) - Math.max(t0, u.t0);
    if (ov > bestOv) {
      bestOv = ov;
      best = u;
    }
  }
  return { speaker: best!.speaker, index: best!.i };
};

type WindowStats = { n: number; sameMean: number; otherMean: number; top1: number };

/** embedding-level view: windows (full, ≥ 80 % speech, inside ONE utterance) from `fromMs` on vs the enrolled centroids */
function windowStats(recs: readonly Rec[], truth: ScenarioTruth, enrolled: readonly EnrolledSpeaker[], fromMs: number): WindowStats {
  let n = 0;
  let same = 0;
  let other = 0;
  let otherN = 0;
  let top1 = 0;
  for (const { ev } of recs) {
    if (ev.type !== 'window' || ev.window.short || ev.window.speechRatio < 0.8 || ev.window.t0 < fromMs) continue;
    const u = truth.utterances.find((x) => ev.window.t0 >= x.t0 && ev.window.t1 <= x.t1);
    if (!u) continue;
    let best: string | undefined;
    let bestCos = -Infinity;
    for (const e of enrolled) {
      const c = cosine(ev.window.emb, e.centroid);
      if (c > bestCos) {
        bestCos = c;
        best = e.speakerId;
      }
      if (e.speakerId === u.speaker) same += c;
      else {
        other += c;
        otherN++;
      }
    }
    n++;
    if (best === u.speaker) top1++;
  }
  return { n, sameMean: same / Math.max(1, n), otherMean: other / Math.max(1, otherN), top1: top1 / Math.max(1, n) };
}

function runQuickRound(fusion: FusionEngineApi, clips: QuickClips, ids: string[]): Omit<RoundLog, 'startMs' | 'trigger'> {
  let state: { active: boolean; current?: string } = { active: false };
  let finished: string[] = [];
  const windows: Record<string, number> = {};
  const speechMs: Record<string, number> = {};
  const ctrl = new QuickRoundController(fusion, {
    onState: (s) => {
      state = s;
    },
    onFinished: (done) => {
      finished = done;
    },
  });
  const skipped: string[] = [];
  ctrl.start(ids);
  while (ctrl.isActive()) {
    const cur = state.current;
    if (cur === undefined) break;
    const clip = clips.get(cur);
    windows[cur] = 0;
    speechMs[cur] = 0;
    if (clip) {
      for (const { ev } of clip) {
        if (state.current !== cur) break; // reached the target: the next person is up, this one stops talking
        if (ev.type === 'frame') {
          ctrl.onFrame(ev.frame);
          if (ev.frame.speech) speechMs[cur]! += 32;
        } else if (ev.type === 'region') fusion.ingestRegion(ev.region);
        else {
          fusion.ingestWindow(ev.window);
          windows[cur]!++;
        }
      }
    }
    if (ctrl.isActive() && state.current === cur) {
      skipped.push(cur); // clip exhausted without 6 s of clean speech
      ctrl.skip();
    }
  }
  return { requested: ids, done: finished, skipped, windows, speechMs };
}

function run(o: RunOpts): RunResult {
  let clock = 0;
  let idSeq = 0;
  const fusion = createFusionEngine({}, { now: () => clock, newId: (p) => `${p}${++idSeq}` });
  if (o.enrolled && o.enrolled.length > 0) fusion.setEnrolled([...o.enrolled]);
  const monitor: RetrainMonitorApi & { feedFrame(clockMs: number, f: VoiceFrame): void } = createRetrainMonitor({
    now: () => clock,
  });
  const swapAt = o.truth.swapAtMs;
  let ri = 0;
  const advance = (to: number): void => {
    while (ri < o.recs.length && o.recs[ri]!.at <= to) {
      const { at, ev } = o.recs[ri++]!;
      clock = Math.max(clock, at);
      if (ev.type === 'frame') monitor.feedFrame(at, ev.frame);
      else if (ev.type === 'region') fusion.ingestRegion(ev.region);
      else fusion.ingestWindow(ev.window);
    }
    clock = Math.max(clock, to);
  };

  const scored: Scored[] = [];
  const suggestions: SuggestionLog[] = [];
  const peakLowRate = { pre: 0, post: 0 };
  let round: RoundLog | undefined;

  for (const e of o.events) {
    advance(e.arrivalMs);
    const d = fusion.attribute({
      segmentId: e.segmentId,
      sourceId: SOURCE,
      t0: e.t0,
      t1: e.t1,
      final: e.final,
      ...(e.providerLabel !== undefined ? { providerLabel: e.providerLabel } : {}),
    });
    if (!e.final) continue;
    const a = d.attribution;
    const t = truthOf(o.truth.utterances, e.trueT0, e.trueT1);
    scored.push({
      id: e.segmentId,
      utteranceIndex: t.index,
      truth: t.speaker,
      pred: d.speakerId,
      top: a.top,
      state: d.state,
      p1: a.p1,
      margin: a.margin,
      arrivalMs: e.arrivalMs,
      trueT0: e.trueT0,
      trueT1: e.trueT1,
      text: e.text,
      windows: d.windowIds.length,
      cands: a.candidates.slice(0, 3).map((c) => ({ id: c.speakerId, p: c.p })),
    });
    // what SessionSpeakerRuntime.recordFinal does
    const runnerUp = a.candidates.find((c, i) => i > 0 && c.speakerId !== 'new')?.speakerId;
    monitor.recordSegment({ id: e.segmentId, state: d.state, top: a.top, margin: a.margin, at: clock, ...(runnerUp ? { runnerUp } : {}) });
    for (const s of fusion.speakers()) if (s.kind === 'cluster') monitor.recordClusterSpeech(s.id, s.speechMs);
    const m = monitor.metrics(clock);
    if (m.windowSize >= 10) {
      const k = swapAt !== undefined && clock >= swapAt ? 'post' : 'pre';
      peakLowRate[k] = Math.max(peakLowRate[k], m.lowRate);
    }
    const sug: Suggestion | undefined = monitor.evaluate(clock);
    const roundWanted = o.round !== undefined && round === undefined && swapAt !== undefined && clock >= swapAt;
    if (sug) {
      const accept = roundWanted;
      suggestions.push({
        at: clock,
        trigger: sug.trigger,
        cause: sug.cause,
        speakerIds: sug.speakerIds,
        lowRate: sug.lowRate,
        recommendQr: sug.recommendQr,
        answer: accept ? 'now' : 'dismissed',
      });
      monitor.answer(sug.id, accept ? 'now' : 'dismissed', clock);
      if (accept) {
        // "Now": the quick round asks exactly the people the suggestion names
        const r = runQuickRound(fusion, o.round!, sug.speakerIds.filter((id) => o.round!.has(id)));
        monitor.roundFinished(clock, r.done);
        round = { startMs: clock, trigger: 'suggestion', ...r };
      }
    } else if (roundWanted && clock >= swapAt! + manualRoundDelayMs) {
      // the monitor stayed quiet: the user notices the degraded captions and starts a round from the settings (everybody)
      const r = runQuickRound(fusion, o.round!, [...o.round!.keys()]);
      monitor.roundFinished(clock, r.done);
      round = { startMs: clock, trigger: 'manual', ...r };
    }
  }
  return {
    scored,
    suggestions,
    ...(round ? { round } : {}),
    speakers: fusion.speakers().map((s) => ({ id: s.id, kind: s.kind, speechMs: s.speechMs, segments: s.segments })),
    createdClusters: fusion.speakers().filter((s) => s.kind === 'cluster').length,
    peakLowRate,
  };
}

// ───────────────────────────── aggregation ─────────────────────────────

type Agg = {
  n: number;
  correct: number;
  abstained: number;
  /** per certainty state: segments, correct among them (abstained = `low` + unknown) */
  state: Record<CertaintyState, { n: number; correct: number }>;
  /** the top candidate of the abstained ones was right */
  abstainedTopCorrect: number;
};
const emptyAgg = (): Agg => ({
  n: 0,
  correct: 0,
  abstained: 0,
  state: { confident: { n: 0, correct: 0 }, uncertain: { n: 0, correct: 0 }, low: { n: 0, correct: 0 } },
  abstainedTopCorrect: 0,
});

function addTo(a: Agg, items: readonly Scored[], map: (s: Scored) => string | undefined = (s) => s.pred): Agg {
  for (const s of items) {
    const pred = map(s);
    const ok = pred !== undefined && pred === s.truth;
    a.n++;
    if (ok) a.correct++;
    if (s.pred === undefined) {
      a.abstained++;
      if (s.top === s.truth) a.abstainedTopCorrect++;
    }
    a.state[s.state].n++;
    if (ok) a.state[s.state].correct++;
  }
  return a;
}
const mergeAgg = (into: Agg, from: Agg): Agg => {
  into.n += from.n;
  into.correct += from.correct;
  into.abstained += from.abstained;
  into.abstainedTopCorrect += from.abstainedTopCorrect;
  for (const k of ['confident', 'uncertain', 'low'] as const) {
    into.state[k].n += from.state[k].n;
    into.state[k].correct += from.state[k].correct;
  }
  return into;
};
const aggOf = (items: readonly Scored[], map?: (s: Scored) => string | undefined): Agg => addTo(emptyAgg(), items, map);
const ratio = (c: number, n: number): number => (n > 0 ? c / n : NaN);
const pct = (x: number, d = 1): string => (Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(d)} %`);
const acc = (a: Agg): number => ratio(a.correct, a.n);
const answeredAcc = (a: Agg): number => ratio(a.correct, a.n - a.abstained);

/** best one-to-one assignment of clusters to true speakers (max correctly attributed segments) */
function bestAssignment(items: readonly Scored[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  const truths = new Set<string>();
  for (const s of items) {
    truths.add(s.truth);
    if (s.pred === undefined) continue;
    const row = counts.get(s.pred) ?? new Map<string, number>();
    row.set(s.truth, (row.get(s.truth) ?? 0) + 1);
    counts.set(s.pred, row);
  }
  const clusters = [...counts.keys()];
  const ts = [...truths];
  let best = -1;
  let bestMap = new Map<string, string>();
  const used = new Set<string>();
  const cur = new Map<string, string>();
  const rec = (ti: number, sum: number): void => {
    if (ti === ts.length) {
      if (sum > best) {
        best = sum;
        bestMap = new Map(cur);
      }
      return;
    }
    rec(ti + 1, sum);
    for (const c of clusters) {
      if (used.has(c)) continue;
      used.add(c);
      cur.set(c, ts[ti]!);
      rec(ti + 1, sum + (counts.get(c)?.get(ts[ti]!) ?? 0));
      cur.delete(c);
      used.delete(c);
    }
  };
  rec(0, 0);
  return bestMap;
}

// ───────────────────────────── evaluation driver ─────────────────────────────

const profiles: EngineProfile[] = Object.values(ENGINE_PROFILES);

type ConvRow = { scenario: string; lang: string; noise: string; speakers: number; profile: string; agg: Agg; suggestions: SuggestionLog[]; agg3?: boolean };
type UnenrolledRow = { scenario: string; lang: string; profile: string; agg: Agg; clusters: number; trueSpeakers: number; mapping: Record<string, string> };

type SwapRow = {
  scenario: string;
  lang: string;
  profile: string;
  swapAtMs: number;
  /** all in position A (control) */
  controlPre: Agg;
  controlPost: Agg;
  controlSuggestions: SuggestionLog[];
  /** window-level view of the post-swap audio against the enrolled centroids (position A control / position B) */
  windows: { control: WindowStats; swapped: WindowStats };
  controlPeakLowRate: { pre: number; post: number };
  swappedPeakLowRate: { pre: number; post: number };
  /** swapped, no quick round (every suggestion dismissed) */
  swappedPre: Agg;
  swappedPost: Agg;
  /** first post-swap suggestion (in the "no round" run) */
  suggestion?: SuggestionLog;
  falseAlarmsBeforeSwap: number;
  /** with the quick round */
  roundRun: { degraded: Agg; after: Agg; afterNoRound: Agg; afterControl: Agg; round?: RoundLog };
};

function truncatedUtterances(truth: ScenarioTruth): Utterance[] {
  return truth.utterances.filter((u) => u.t1 <= limitMs);
}

async function loadTruth(id: string): Promise<ScenarioTruth> {
  return (await Bun.file(datasetPath('scenarios', `${id}.json`)).json()) as ScenarioTruth;
}

const dumpLines: string[] = [];
/** `--dump FILE`: every scored final of every run as JSON lines (diagnosis) */
function dumpRun(label: string, r: RunResult): RunResult {
  if (dumpFile) {
    for (const x of r.scored) dumpLines.push(JSON.stringify({ run: label, ...x }));
    dumpLines.push(JSON.stringify({ run: label, suggestions: r.suggestions, round: r.round ?? null, speakers: r.speakers }));
  }
  return r;
}

const eventsFor = (truth: ScenarioTruth, profile: EngineProfile): SimEvent[] =>
  simulateEngine(truncatedUtterances(truth), profile, truth.id).filter((e) => e.arrivalMs <= limitMs && e.trueT1 <= limitMs);

// ───────────────────────────── main ─────────────────────────────

const started = performance.now();
const index = (await Bun.file(datasetPath(INDEX_FILE)).json()) as DatasetIndex;
const speakerByKey = new Map(index.speakers.map((s) => [s.key, s]));
const allIds = index.scenarios.map((s) => s.id);
const ids = only ?? allIds;
for (const id of ids) if (!allIds.includes(id)) throw new Error(`unknown scenario ${id}; available: ${allIds.join(', ')}`);

const vadBytes = await modelBytes(VAD_MODEL, 'silero.onnx');
const embedderBytes = await modelBytes(ANALYSIS_MODELS.embedder[variant], variant === 'fp32' ? 'wespeaker.onnx' : 'wespeaker_int8.onnx');
cacheSalt = await computeCacheSalt([VAD_MODEL.sha256, ANALYSIS_MODELS.embedder[variant].sha256]);
const tLoad = performance.now();
analysis = await createLocalAnalysis({ models: { vad: vadBytes, embedder: embedderBytes, variant } });
log(`models loaded (embedder ${variant}, provider ${analysis.provider}, dim ${analysis.embedder.dim}) in ${(performance.now() - tLoad).toFixed(0)} ms`);

const conversationRows: ConvRow[] = [];
const unenrolledRows: UnenrolledRow[] = [];
const swapRows: SwapRow[] = [];
const enrollInfo = new Map<string, Enrolled>();

for (const id of ids) {
  const truth = await loadTruth(id);
  const enrolled = await Promise.all(truth.speakers.map((k) => enroll(speakerByKey.get(k)!)));
  for (const e of enrolled) enrollInfo.set(e.speakerId, e);

  if (truth.kind === 'conversation') {
    const recs = await recordedFile(SOURCE, truth.files.main, limitMs);
    for (const profile of profiles) {
      const events = eventsFor(truth, profile);
      const r = dumpRun(`${id}/${profile.id}/enrolled`, run({ truth, recs, events, enrolled }));
      conversationRows.push({
        scenario: id,
        lang: truth.lang,
        noise: truth.noise,
        speakers: truth.speakers.length,
        profile: profile.id,
        agg: aggOf(r.scored),
        suggestions: r.suggestions,
      });
      // unenrolled mode: nobody enrolled, clusters mapped to the true speakers by the best assignment
      const u = dumpRun(`${id}/${profile.id}/unenrolled`, run({ truth, recs, events }));
      const mapping = bestAssignment(u.scored);
      unenrolledRows.push({
        scenario: id,
        lang: truth.lang,
        profile: profile.id,
        agg: aggOf(u.scored, (s) => (s.pred === undefined ? undefined : mapping.get(s.pred))),
        clusters: u.createdClusters,
        trueSpeakers: truth.speakers.length,
        mapping: Object.fromEntries(mapping),
      });
      const row = conversationRows[conversationRows.length - 1]!;
      log(`${id} [${profile.id}] enrolled ${pct(acc(row.agg))} (${row.agg.n} finals), unenrolled ${pct(acc(unenrolledRows[unenrolledRows.length - 1]!.agg))}`);
    }
  } else {
    const swapAt = truth.swapAtMs!;
    const recsA = await recordedFile(SOURCE, truth.files.main, limitMs);
    const recsAB = await recordedFile(SOURCE, truth.files.swapped!, limitMs);
    const clips: QuickClips = new Map();
    for (const [key, q] of Object.entries(truth.quick ?? {})) clips.set(key, await recordedFile(`quick-${key}`, q.file, Infinity));
    for (const profile of profiles) {
      const events = eventsFor(truth, profile);
      const control = dumpRun(`${id}/${profile.id}/control`, run({ truth, recs: recsA, events, enrolled }));
      const swappedNoRound = dumpRun(`${id}/${profile.id}/swapped`, run({ truth, recs: recsAB, events, enrolled }));
      const withRound = dumpRun(`${id}/${profile.id}/round`, run({ truth, recs: recsAB, events, enrolled, round: clips }));

      const pre = (s: Scored) => s.trueT1 <= swapAt;
      const post = (s: Scored) => s.trueT0 >= swapAt;
      const firstPost = swappedNoRound.suggestions.find((s) => s.at >= swapAt);
      const startMs = withRound.round?.startMs;
      const degraded = (s: Scored) => post(s) && (startMs === undefined || s.trueT0 < startMs);
      const after = (s: Scored) => startMs !== undefined && post(s) && s.trueT0 >= startMs;
      const row: SwapRow = {
        scenario: id,
        lang: truth.lang,
        profile: profile.id,
        swapAtMs: swapAt,
        controlPre: aggOf(control.scored.filter(pre)),
        controlPost: aggOf(control.scored.filter(post)),
        controlSuggestions: control.suggestions,
        windows: { control: windowStats(recsA, truth, enrolled, swapAt), swapped: windowStats(recsAB, truth, enrolled, swapAt) },
        controlPeakLowRate: control.peakLowRate,
        swappedPeakLowRate: swappedNoRound.peakLowRate,
        swappedPre: aggOf(swappedNoRound.scored.filter(pre)),
        swappedPost: aggOf(swappedNoRound.scored.filter(post)),
        ...(firstPost ? { suggestion: firstPost } : {}),
        falseAlarmsBeforeSwap: swappedNoRound.suggestions.filter((s) => s.at < swapAt).length,
        roundRun: {
          degraded: aggOf(withRound.scored.filter(degraded)),
          after: aggOf(withRound.scored.filter(after)),
          afterNoRound: aggOf(swappedNoRound.scored.filter(after)),
          afterControl: aggOf(control.scored.filter(after)),
          ...(withRound.round ? { round: withRound.round } : {}),
        },
      };
      swapRows.push(row);
      log(
        `${id} [${profile.id}] control post ${pct(acc(row.controlPost))}, swapped post ${pct(acc(row.swappedPost))}, ` +
          `suggestion ${firstPost ? `${firstPost.trigger} at +${((firstPost.at - swapAt) / 1000).toFixed(1)} s` : 'none'}, after round ${pct(acc(row.roundRun.after))} (no round ${pct(acc(row.roundRun.afterNoRound))})`,
      );
    }
  }
}

// ───────────────────────────── report ─────────────────────────────

const totalWallS = (performance.now() - started) / 1000;
const sumAgg = (rows: { agg: Agg }[]): Agg => rows.reduce((a, r) => mergeAgg(a, r.agg), emptyAgg());
const summaryRow = (label: string, a: Agg): string =>
  `| ${label} | ${a.n} | ${pct(acc(a))} | ${pct(ratio(a.abstained, a.n))} | ${pct(answeredAcc(a))} | ${pct(ratio(a.state.confident.n, a.n))} / ${pct(ratio(a.state.confident.correct, a.state.confident.n))} | ${pct(ratio(a.state.uncertain.n, a.n))} / ${pct(ratio(a.state.uncertain.correct, a.state.uncertain.n))} | ${pct(ratio(a.state.low.n, a.n))} |`;
const TABLE_HEAD =
  '| | finals | accuracy | abstained | acc. of answered | confident: share / acc. | uncertain: share / acc. | low: share |\n|---|---:|---:|---:|---:|---:|---:|---:|';

const md: string[] = [];
const out = (s = ''): void => void md.push(s);
const profileLabel = (id: string): string => ENGINE_PROFILES[id]?.label ?? id;

out('# Speaker-separation evaluation report (P3)');
out();
out(
  `Generated by \`bun scripts/p3/eval.ts${args.length ? ' ' + args.join(' ') : ''}\` on ${new Date().toISOString().slice(0, 10)}. ` +
    `Real Silero VAD + WeSpeaker ResNet34 (${variant}, onnxruntime-web ${analysis.provider} under Bun), real fusion engine, real retrain monitor and quick round; synthetic Piper-TTS dataset (see [speaker-eval.md](speaker-eval.md)).`,
);
out();
const regionCfg = { ...DEFAULT_REGION_CONFIG, ...regionOverrides };
const windowCfg = { ...DEFAULT_WINDOW_CONFIG, ...windowOverrides };
const overridden = Object.keys(regionOverrides).length + Object.keys(windowOverrides).length > 0;
out(
  `- scenarios: ${ids.join(', ')}${minutes !== undefined ? ` (first ${minutes} min of each)` : ''}\n` +
    `- pipeline geometry${overridden ? ' (**overridden on the command line**)' : ' (library defaults)'}: ${windowCfg.windowMs} ms windows, ${windowCfg.hopMs} ms hop, regions close after ${regionCfg.closeSilenceMs} ms of silence, ≥ ${regionCfg.minSpeechMs} ms of speech to open, ` +
    `regions / tails down to ${windowCfg.minWindowMs} / ${windowCfg.minTailMs} ms get a (short) window\n` +
    (audioMsProcessed > 0
      ? `- audio through VAD + embedder in this run: ${(audioMsProcessed / 1000).toFixed(0)} s in ${(pipelineWallMs / 1000).toFixed(0)} s (${(audioMsProcessed / Math.max(1, pipelineWallMs)).toFixed(2)}× real time on a shared 4-core machine, includes the enrollment clips), pipeline errors: ${pipelineErrors}\n`
      : '- VAD + embedder output of every file came from the on-disk cache (no audio was analysed in this run)\n') +
    `- total run time: ${totalWallS.toFixed(0)} s`,
);
out();
out('A *turn* is one final segment from the engine simulator. It is **correct** when the attributed speaker equals the speaker of the ground-truth utterance with the largest time overlap with the segment\'s true speech span. An *abstained* turn (certainty `low` / unknown bubble) counts as wrong in `accuracy`; `acc. of answered` excludes them. The certainty columns split the same turns by the state the engine reported (`low` ⇒ abstained, its accuracy is by definition 0).');
out();
out('Engine timing profiles (sim-engine.ts):');
for (const p of profiles) out(`- \`${p.id}\`: ${p.label}`);
out();

const results: Record<string, unknown> = {};
const passFail: { ok: boolean | undefined; line: string }[] = [];

// enrollment
out('## Enrollment');
out();
out('| speaker | name | lang | clean windows |');
out('|---|---|---|---:|');
for (const [k, e] of [...enrollInfo].sort(([a], [b]) => a.localeCompare(b))) {
  const sp = speakerByKey.get(k)!;
  out(`| ${k} | ${sp.name} | ${sp.lang} | ${e.cleanWindows} |`);
}
out();

const convProfileSum = (profile: string, pred: (r: ConvRow) => boolean) => sumAgg(conversationRows.filter((r) => r.profile === profile && pred(r)));

if (conversationRows.length > 0) {
  out('## Turn attribution, enrolled speakers');
  out();
  out('### Per scenario × engine profile');
  out();
  out(TABLE_HEAD.replace('| |', '| scenario / profile |'));
  for (const r of conversationRows) out(summaryRow(`${r.scenario} / ${r.profile}`, r.agg));
  out();

  out('### Aggregates');
  out();
  out(TABLE_HEAD.replace('| |', '| group / profile |'));
  const groups: [string, (r: ConvRow) => boolean][] = [
    ['3-person scripted set (en-3a, de-3a, en-3b, de-3b)', (r) => THREE_PERSON_SET.includes(r.scenario)],
    ['all conversations', () => true],
    ['English', (r) => r.lang === 'en'],
    ['German', (r) => r.lang === 'de'],
    ['calm', (r) => r.noise === 'calm'],
    ['noisy (en-3a-noisy)', (r) => r.noise === 'noisy'],
    ['5 speakers (en-5)', (r) => r.speakers === 5],
  ];
  const aggregates: Record<string, Record<string, unknown>> = {};
  for (const [label, pred] of groups) {
    for (const p of profiles) {
      const a = convProfileSum(p.id, pred);
      if (a.n === 0) continue;
      out(summaryRow(`${label} / ${p.id}`, a));
      (aggregates[label] ??= {})[p.id] = { finals: a.n, accuracy: acc(a), abstained: ratio(a.abstained, a.n), accuracyOfAnswered: answeredAcc(a) };
    }
  }
  results.enrolledAggregates = aggregates;
  out();

  out('### Certainty-state distribution (all conversations, all profiles)');
  out();
  const all = sumAgg(conversationRows);
  out('| state | share | accuracy within |');
  out('|---|---:|---:|');
  for (const k of ['confident', 'uncertain', 'low'] as const) out(`| ${k} | ${pct(ratio(all.state[k].n, all.n))} | ${pct(ratio(all.state[k].correct, all.state[k].n))} |`);
  out();
  out(`Among the abstained turns the engine's top candidate was right ${pct(ratio(all.abstainedTopCorrect, all.abstained))} of the time (${all.abstainedTopCorrect} of ${all.abstained}).`);
  out();

  const falseAlarms = conversationRows.filter((r) => r.suggestions.length > 0);
  out('### Re-training suggestions in the stationary conversations (false alarms)');
  out();
  if (falseAlarms.length === 0) out('None fired in any conversation × profile run.');
  else {
    out('| scenario / profile | at (s) | trigger | cause | people |');
    out('|---|---:|---|---|---|');
    for (const r of falseAlarms) for (const s of r.suggestions) out(`| ${r.scenario} / ${r.profile} | ${(s.at / 1000).toFixed(0)} | ${s.trigger} | ${s.cause} | ${s.speakerIds.join(', ')} |`);
  }
  out();

  // targets
  for (const p of profiles) {
    const a = convProfileSum(p.id, (r) => THREE_PERSON_SET.includes(r.scenario));
    if (a.n === 0) continue;
    passFail.push({ ok: acc(a) >= TARGET_TURN_ACC, line: `3-person scripted set turn accuracy, abstentions count as wrong [${p.id}]: ${pct(acc(a))} (target ≥ ${pct(TARGET_TURN_ACC, 0)}, ${a.n} finals)` });
    passFail.push({ ok: answeredAcc(a) >= TARGET_TURN_ACC, line: `3-person scripted set turn accuracy of the answered turns [${p.id}]: ${pct(answeredAcc(a))} (target ≥ ${pct(TARGET_TURN_ACC, 0)}, abstained ${pct(ratio(a.abstained, a.n))})` });
  }

  out('## Unenrolled mode (nobody enrolled; clusters mapped to speakers by best assignment)');
  out();
  out('| scenario / profile | finals | accuracy | abstained | clusters created | true speakers |');
  out('|---|---:|---:|---:|---:|---:|');
  for (const r of unenrolledRows) out(`| ${r.scenario} / ${r.profile} | ${r.agg.n} | ${pct(acc(r.agg))} | ${pct(ratio(r.agg.abstained, r.agg.n))} | ${r.clusters} | ${r.trueSpeakers} |`);
  out();
  out('| group / profile | finals | accuracy | abstained |');
  out('|---|---:|---:|---:|');
  for (const [label, pred] of [
    ['3-person calm set', (r: UnenrolledRow) => THREE_PERSON_SET.includes(r.scenario)],
    ['all conversations', () => true],
  ] as [string, (r: UnenrolledRow) => boolean][]) {
    for (const p of profiles) {
      const a = sumAgg(unenrolledRows.filter((r) => r.profile === p.id && pred(r)));
      if (a.n > 0) out(`| ${label} / ${p.id} | ${a.n} | ${pct(acc(a))} | ${pct(ratio(a.abstained, a.n))} |`);
    }
  }
  out();
  results.enrolled = conversationRows.map((r) => ({ scenario: r.scenario, profile: r.profile, finals: r.agg.n, accuracy: acc(r.agg), abstained: ratio(r.agg.abstained, r.agg.n), suggestions: r.suggestions.length }));
  results.unenrolled = unenrolledRows.map((r) => ({ scenario: r.scenario, profile: r.profile, finals: r.agg.n, accuracy: acc(r.agg), clusters: r.clusters, trueSpeakers: r.trueSpeakers }));
}

if (swapRows.length > 0) {
  out('## Swapped-mic scenario (end to end)');
  out();
  out(
    'The three people are enrolled in acoustic position A. At the swap time (100 s) the room changes to position B (farther, filtered, reverberant, everybody in a different seat). ' +
      '*control* = the same conversation entirely in position A; *swapped* = A until the swap, then B. ' +
      'The `RetrainMonitor` sees every final; if it suggests re-training after the swap the suggestion is answered "Now" and the quick round asks the people it names. ' +
      `If the monitor stays quiet, the round is started by the "user" ${manualRoundDelayMs / 1000} s after the swap for everybody (\`manual\`). ` +
      'In the round each person reads their ~10 s clip (recorded in position B) through the same analysis pipeline while `QuickRoundController` forces the speaker (6 s of VAD speech each, the person stops when the target is reached). ' +
      'Then the conversation continues and the *remainder* (segments that start after the round) is scored.',
  );
  out();
  out('| scenario / profile | control pre-swap | control post-swap | swapped pre-swap | swapped post-swap (no round) | confident share post-swap: control → swapped | peak rolling lowRate post-swap: control → swapped |');
  out('|---|---:|---:|---:|---:|---|---|');
  for (const r of swapRows) {
    out(
      `| ${r.scenario} / ${r.profile} | ${pct(acc(r.controlPre))} | ${pct(acc(r.controlPost))} | ${pct(acc(r.swappedPre))} | ${pct(acc(r.swappedPost))} | ` +
        `${pct(ratio(r.controlPost.state.confident.n, r.controlPost.n), 0)} → ${pct(ratio(r.swappedPost.state.confident.n, r.swappedPost.n), 0)} | ${pct(r.controlPeakLowRate.post, 0)} → ${pct(r.swappedPeakLowRate.post, 0)} |`,
    );
  }
  out();
  out('### Embedding level: post-swap windows vs the enrolled centroids');
  out();
  out('Full, speech-dominated 1.5 s windows that lie inside one utterance, from the swap time on (engine-independent, so per scenario only).');
  out();
  out('| scenario | windows | mean cosine to own centroid: A → B | mean cosine to the other centroids: A → B | nearest-centroid accuracy: A → B |');
  out('|---|---:|---|---|---|');
  for (const r of swapRows.filter((x) => x.profile === profiles[0]!.id)) {
    const { control: c, swapped: w } = r.windows;
    out(`| ${r.scenario} | ${c.n} → ${w.n} | ${c.sameMean.toFixed(3)} → ${w.sameMean.toFixed(3)} | ${c.otherMean.toFixed(3)} → ${w.otherMean.toFixed(3)} | ${pct(c.top1)} → ${pct(w.top1)} |`);
  }
  out();
  out('### Re-training suggestion and quick round');
  out();
  out('| scenario / profile | monitor suggestion after the swap | round started | people asked | VAD speech collected (s) / forced windows | before the round (swap → round) | **after the round** (remainder) | same remainder, no round | same remainder, control (A) |');
  out('|---|---|---|---|---|---:|---:|---:|---:|');
  for (const r of swapRows) {
    const s = r.suggestion;
    const rd = r.roundRun.round;
    out(
      `| ${r.scenario} / ${r.profile} | ${s ? `**${s.trigger}**, +${((s.at - r.swapAtMs) / 1000).toFixed(1)} s (lowRate ${pct(s.lowRate, 0)}, cause ${s.cause}${s.recommendQr ? ', QR' : ''})` : 'did not fire'} | ` +
        `${rd ? `${rd.trigger}, +${((rd.startMs - r.swapAtMs) / 1000).toFixed(1)} s` : 'never'} | ${rd ? rd.requested.map((k) => k.split('-').pop()).join(', ') + (rd.skipped.length ? ` (skipped: ${rd.skipped.join(', ')})` : '') : '–'} | ` +
        `${rd ? Object.entries(rd.speechMs).map(([k, v]) => `${(v / 1000).toFixed(1)}/${rd.windows[k]}`).join(', ') : '–'} | ` +
        `${pct(acc(r.roundRun.degraded))} (n=${r.roundRun.degraded.n}) | **${pct(acc(r.roundRun.after))}** (n=${r.roundRun.after.n}) | ${pct(acc(r.roundRun.afterNoRound))} | ${pct(acc(r.roundRun.afterControl))} |`,
    );
  }
  out();
  const falseSwap = swapRows.filter((r) => r.falseAlarmsBeforeSwap > 0 || r.controlSuggestions.length > 0);
  out(
    falseSwap.length === 0
      ? 'No suggestion fired before the swap, and none in the control runs.'
      : `False alarms: ${falseSwap.map((r) => `${r.scenario}/${r.profile}: ${r.falseAlarmsBeforeSwap} before the swap, ${r.controlSuggestions.length} in control`).join('; ')}.`,
  );
  out();
  out('### Pooled over both languages');
  out();
  out(TABLE_HEAD.replace('| |', '| phase / profile |'));
  for (const p of profiles) {
    const rows = swapRows.filter((r) => r.profile === p.id);
    const sum = (f: (r: SwapRow) => Agg) => rows.reduce((a, r) => mergeAgg(a, f(r)), emptyAgg());
    out(summaryRow(`control, post-swap period / ${p.id}`, sum((r) => r.controlPost)));
    out(summaryRow(`swapped, before the round (swap → round) / ${p.id}`, sum((r) => r.roundRun.degraded)));
    out(summaryRow(`swapped, after the round / ${p.id}`, sum((r) => r.roundRun.after)));
    out(summaryRow(`swapped, same remainder without a round / ${p.id}`, sum((r) => r.roundRun.afterNoRound)));
    const a = sum((r) => r.roundRun.after);
    const fired = rows.filter((r) => r.roundRun.round).length;
    const trig = rows.map((r) => r.roundRun.round?.trigger).filter((t) => t !== undefined);
    const how = `${fired}/${rows.length} scenarios had a round (${trig.join(', ') || 'none'})`;
    passFail.push({
      ok: a.n > 0 ? acc(a) >= TARGET_AFTER_ROUND_ACC : false,
      line: a.n > 0
        ? `after quick round, remainder, abstentions count as wrong [${p.id}]: ${pct(acc(a))} (target ≥ ${pct(TARGET_AFTER_ROUND_ACC, 0)}, ${a.n} finals, ${how})`
        : `after quick round [${p.id}]: no remainder to score (${how})`,
    });
    if (a.n > 0) {
      passFail.push({
        ok: answeredAcc(a) >= TARGET_AFTER_ROUND_ACC,
        line: `after quick round, remainder, accuracy of the answered turns [${p.id}]: ${pct(answeredAcc(a))} (target ≥ ${pct(TARGET_AFTER_ROUND_ACC, 0)}, abstained ${pct(ratio(a.abstained, a.n))})`,
      });
    }
  }
  out();
  results.swap = swapRows.map((r) => ({
    scenario: r.scenario,
    profile: r.profile,
    controlPostSwap: acc(r.controlPost),
    swappedPreSwap: acc(r.swappedPre),
    swappedPostSwap: acc(r.swappedPost),
    suggestionAfterMs: r.suggestion ? r.suggestion.at - r.swapAtMs : null,
    suggestion: r.suggestion ?? null,
    windows: r.windows,
    peakLowRate: { control: r.controlPeakLowRate, swapped: r.swappedPeakLowRate },
    degraded: acc(r.roundRun.degraded),
    afterRound: acc(r.roundRun.after),
    afterRoundFinals: r.roundRun.after.n,
    afterNoRound: acc(r.roundRun.afterNoRound),
    afterControl: acc(r.roundRun.afterControl),
    round: r.roundRun.round ?? null,
  }));
}

out('## Targets');
out();
if (passFail.length === 0) out('Nothing to compare (no scenario of the target sets was evaluated).');
for (const p of passFail) out(`- ${p.ok ? 'PASS' : 'FAIL'}: ${p.line}`);
out();
out('## JSON summary');
out();
const summary = {
  variant,
  provider: analysis.provider,
  scenarios: ids,
  minutes: minutes ?? null,
  pipelineRealTimeFactor: audioMsProcessed / Math.max(1, pipelineWallMs),
  runSeconds: totalWallS,
  targets: passFail.map((p) => ({ pass: p.ok, line: p.line })),
  ...results,
};
out('```json');
out(JSON.stringify(summary, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? null : v), 2));
out('```');

const text = md.join('\n') + '\n';
console.log(text);
for (const p of passFail) console.log(`${p.ok ? 'PASS' : 'FAIL'}  ${p.line}`);

const reportPath = outFile ?? (partial || noReport ? undefined : join(dirname(import.meta.dir), '..', 'docs', 'speaker-eval-report.md'));
if (reportPath) {
  await Bun.write(reportPath, text);
  log(`report written to ${reportPath}`);
}
if (dumpFile) await Bun.write(dumpFile, dumpLines.join('\n') + '\n');
await analysis.close();
process.exit(0);

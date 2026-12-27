/** Shared types + paths of the synthetic P3 dataset (written by gen-dataset.ts, read by eval.ts). */
import { join } from 'node:path';

export const SAMPLE_RATE = 16000;
export const DATASET_DIR = process.env.DC_P3_DATASET ?? '/data/cache/dc/p3/dataset';
export const INDEX_FILE = 'index.json';

export type Lang = 'en' | 'de';
/** acoustic position: A = near/clean (enrollment), B = far/filtered/reverberant */
export type Position = 'A' | 'B';

export type DatasetSpeaker = {
  /** stable key, also the speakerId used by the eval (`en-18`, `de-thorsten`) */
  key: string;
  name: string;
  lang: Lang;
  /** Piper voice name */
  voice: string;
  /** Piper multi-speaker id (libritts only) */
  piperSpeakerId?: number;
  /** Piper length_scale (speaking-rate variety) */
  lengthScale: number;
  /** acoustic seat (0..2) in position A; the enrollment clip is rendered with it */
  seatA: number;
  /** dataset-relative path of the enrollment clip, its text and duration */
  enrollFile: string;
  enrollText: string;
  enrollMs: number;
};

export type UtteranceKind = 'question' | 'statement' | 'answer' | 'short' | 'interjection';

export type Utterance = {
  i: number;
  /** DatasetSpeaker.key */
  speaker: string;
  text: string;
  kind: UtteranceKind;
  /** ms in the scenario audio (speech onset .. end, silence trimmed) */
  t0: number;
  t1: number;
  /** the one scripted overlap: this utterance starts ~0.5 s before the previous one ends */
  overlap?: boolean;
};

export type ScenarioFiles = {
  /** the main audio of the scenario (conversations: the mix; swap: the control = all in position A) */
  main: string;
  /** swap scenarios: position A for t < swapAtMs, position B (seats permuted) afterwards */
  swapped?: string;
  /** swap scenarios: the whole conversation in position B */
  positionB?: string;
};

export type ScenarioTruth = {
  id: string;
  kind: 'conversation' | 'swap';
  lang: Lang;
  description: string;
  noise: 'calm' | 'noisy';
  speakers: string[];
  durationMs: number;
  files: ScenarioFiles;
  utterances: Utterance[];
  /** swap scenarios only */
  swapAtMs?: number;
  /** swap scenarios: speaker key -> position-B seat index (the acoustic positions are permuted vs. enrollment) */
  seatB?: Record<string, number>;
  /** swap scenarios: ~8 s read clips of each speaker rendered in position B (the quick round material) */
  quick?: Record<string, { file: string; text: string; ms: number }>;
};

export type ScenarioSummary = {
  id: string;
  kind: ScenarioTruth['kind'];
  lang: Lang;
  noise: ScenarioTruth['noise'];
  speakers: string[];
  durationMs: number;
  utterances: number;
  truthFile: string;
  swapAtMs?: number;
};

export type DatasetIndex = {
  version: 1;
  sampleRate: number;
  tts: string;
  speakers: DatasetSpeaker[];
  scenarios: ScenarioSummary[];
  /** sha256 (hex, first 16) of every generated wav, by dataset-relative path */
  hashes: Record<string, string>;
};

export const datasetPath = (...parts: string[]): string => join(DATASET_DIR, ...parts);

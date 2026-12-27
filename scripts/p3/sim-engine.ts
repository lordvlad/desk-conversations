/**
 * Deterministic STT-engine simulator for the offline speaker evaluation (docs/speaker-eval.md).
 *
 * Turns ground-truth utterances (what was *really* said, when) into the events a streaming engine would deliver:
 * interim hypotheses and final segments whose `t0/t1` carry the engine's characteristic errors.
 *
 *  - Web-Speech-like: `t0` = time of the first recognised word ≈ onset + 0.7 s, `t1` = *arrival* of the final ≈ end + 0.6 s.
 *  - Cloud-like: accurate word times (± a few tens of ms), the final arrives ~0.35 s after the last word.
 *  - Optional provider diarization labels (anonymous `0`, `1`, … in order of first appearance) with a configurable error rate.
 *
 * Long utterances are split into several final segments (sentence / comma boundaries), the way engines endpoint them.
 * All times are scenario ms (= audio ms of the single mic source; the session offset is 0 in the eval).
 */
import { makeRng, rngBetween, rngPick } from './lib/prng';

export type SimUtterance = { speaker: string; text: string; t0: number; t1: number };

export type EngineProfile = {
  id: string;
  label: string;
  /** reported `t0` = true segment start + this (first recognised word) … */
  onsetLagMs: number;
  /** … ± uniform jitter */
  onsetJitterMs: number;
  /** reported `t1` (= arrival of the final) = true segment end + this … */
  endLagMs: number;
  endJitterMs: number;
  /** cloud engines: reported times are the words' times, arrival is `arrivalExtraMs` after `t1`. Web Speech: `t1` IS the arrival (0). */
  arrivalExtraMs: number;
  /** interim hypotheses every this many ms between the first recognised word and the final (0 = none) */
  interimEveryMs: number;
  /** finals longer than this many words are split at sentence ends, then at commas (0 = never split) */
  splitMaxWords: number;
  /** provider diarization: undefined = the engine has none */
  provider?: { errorRate: number; labelOnInterims: boolean };
};

export type SimEvent = {
  /** `${utteranceIndex}.${segmentIndex}`: interims and the final of one segment share it */
  segmentId: string;
  final: boolean;
  /** engine-reported span (scenario ms) */
  t0: number;
  t1: number;
  /** when the event reaches the attributor (scenario ms); events are sorted by it */
  arrivalMs: number;
  text: string;
  providerLabel?: string;
  /** ground truth, for scoring only (never given to the attributor) */
  utteranceIndex: number;
  trueSpeaker: string;
  /** the segment's true speech span */
  trueT0: number;
  trueT1: number;
};

export const ENGINE_PROFILES: Record<string, EngineProfile> = {
  webspeech: {
    id: 'webspeech',
    label: 'Web-Speech-like (t0 ≈ onset + 0.7 s, t1 = arrival ≈ end + 0.6 s)',
    onsetLagMs: 700,
    onsetJitterMs: 150,
    endLagMs: 600,
    endJitterMs: 120,
    arrivalExtraMs: 0,
    interimEveryMs: 500,
    splitMaxWords: 0,
  },
  cloud: {
    id: 'cloud',
    label: 'cloud-like (accurate word times, final ≈ 0.35 s after the last word)',
    onsetLagMs: 0,
    onsetJitterMs: 40,
    endLagMs: 0,
    endJitterMs: 40,
    arrivalExtraMs: 350,
    interimEveryMs: 300,
    splitMaxWords: 16,
  },
  'cloud-diarized': {
    id: 'cloud-diarized',
    label: 'cloud-like + provider diarization labels (8 % wrong)',
    onsetLagMs: 0,
    onsetJitterMs: 40,
    endLagMs: 0,
    endJitterMs: 40,
    arrivalExtraMs: 350,
    interimEveryMs: 300,
    splitMaxWords: 16,
    provider: { errorRate: 0.08, labelOnInterims: false },
  },
};

const wordsOf = (t: string): string[] => t.split(/\s+/).filter(Boolean);

/** sentence ends first, then (for pieces still over `maxWords`) the comma closest to the middle */
export function splitText(text: string, maxWords: number): string[] {
  if (maxWords <= 0) return [text];
  const out: string[] = [];
  const split = (piece: string): void => {
    if (wordsOf(piece).length <= maxWords) {
      out.push(piece);
      return;
    }
    const w = wordsOf(piece);
    let best = -1;
    let bestDist = Infinity;
    w.forEach((tok, i) => {
      if (i < w.length - 1 && /[,;:]$/.test(tok) && i >= 3 && w.length - i - 1 >= 3) {
        const d = Math.abs(i + 1 - w.length / 2);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
    });
    if (best < 0) out.push(piece);
    else {
      split(w.slice(0, best + 1).join(' '));
      split(w.slice(best + 1).join(' '));
    }
  };
  for (const s of text.split(/(?<=[.!?])\s+/).filter(Boolean)) split(s);
  return out;
}

/**
 * Simulates the engine over `utterances` (any order; they are processed by time). Same inputs + seed ⇒ same events.
 */
export function simulateEngine(utterances: readonly SimUtterance[], profile: EngineProfile, seed: string | number = 1): SimEvent[] {
  const rng = makeRng(`sim:${profile.id}:${seed}`);
  const events: SimEvent[] = [];
  const labelOf = new Map<string, string>();
  const labels: string[] = [];
  const providerLabel = (speaker: string): string | undefined => {
    if (!profile.provider) return undefined;
    if (!labelOf.has(speaker)) {
      const l = String(labelOf.size);
      labelOf.set(speaker, l);
      labels.push(l);
    }
    const right = labelOf.get(speaker)!;
    const others = labels.filter((l) => l !== right);
    return others.length > 0 && rng() < profile.provider.errorRate ? rngPick(rng, others) : right;
  };
  const jitter = (j: number): number => (j > 0 ? rngBetween(rng, -j, j) : 0);

  const sorted = utterances.map((u, i) => ({ u, i })).sort((a, b) => a.u.t0 - b.u.t0 || a.i - b.i);
  for (const { u, i } of sorted) {
    const pieces = splitText(u.text, profile.splitMaxWords);
    // word-proportional (character-weighted) timing inside the utterance
    const weights = pieces.map((p) => Math.max(1, p.replace(/\s+/g, '').length));
    const total = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    pieces.forEach((piece, k) => {
      const s0 = u.t0 + ((u.t1 - u.t0) * acc) / total;
      acc += weights[k]!;
      const s1 = u.t0 + ((u.t1 - u.t0) * acc) / total;
      const segmentId = `${i}.${k}`;
      const dur = s1 - s0;
      let first = s0 + profile.onsetLagMs + jitter(profile.onsetJitterMs);
      first = Math.min(first, Math.max(s0, s1 - Math.min(150, dur / 2)));
      first = Math.max(first, s0);
      const reportedT1 = s1 + profile.endLagMs + jitter(profile.endJitterMs);
      const arrival = reportedT1 + profile.arrivalExtraMs;
      const toks = wordsOf(piece);
      const base = { segmentId, utteranceIndex: i, trueSpeaker: u.speaker, trueT0: s0, trueT1: s1 };
      if (profile.interimEveryMs > 0) {
        for (let now = first + profile.interimEveryMs; now < arrival - 100; now += profile.interimEveryMs) {
          const frac = Math.min(1, Math.max(0, (now - first) / Math.max(1, reportedT1 - first)));
          const n = Math.max(1, Math.min(toks.length, Math.ceil(frac * toks.length)));
          const label = profile.provider?.labelOnInterims ? providerLabel(u.speaker) : undefined;
          events.push({ ...base, final: false, t0: first, t1: now, arrivalMs: now, text: toks.slice(0, n).join(' '), ...(label ? { providerLabel: label } : {}) });
        }
      }
      const label = providerLabel(u.speaker);
      events.push({ ...base, final: true, t0: first, t1: reportedT1, arrivalMs: arrival, text: piece, ...(label ? { providerLabel: label } : {}) });
    });
  }
  // stable order: arrival time, interims before the final of the same instant
  return events.map((e, idx) => ({ e, idx })).sort((a, b) => a.e.arrivalMs - b.e.arrivalMs || a.idx - b.idx).map((x) => x.e);
}

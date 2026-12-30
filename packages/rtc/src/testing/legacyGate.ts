import { tokenize } from '../similarity';

/**
 * The cross-talk gate as it shipped before the rework (dominance bins on arrival time + token Jaccard > 0.6, sticky
 * verdicts). Kept ONLY as the baseline of the simulation test that reports before/after duplicate counts.
 */
const DUPLICATE_JACCARD = 0.6;
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}


/*
 * Cross-talk handling for guest phones that also hear other people (DESIGN §5.7 "Cross-talk / bleed").
 *
 * 1. Dominance gating: every source reports VAD-gated RMS; time is cut into aligned 100 ms bins and the loudest
 *    source owns a bin. A segment is "dominant" when its source owns the most voiced bins it spans.
 * 2. Text similarity: a segment from a non-dominant source is dropped when its normalised token set has Jaccard
 *    similarity > 0.6 with text another source produced within ±1.5 s.
 */

export const BIN_MS = 100;

type Bin = { energy: number; frames: number };

export type Dominance = {
  /** share of voiced bins in the window owned by the source, 0..1 */
  share: number;
  /** voiced bins in the window (any source) */
  voiced: number;
};

export class DominanceTracker {
  private bins = new Map<string, Map<number, Bin>>();

  constructor(private keepMs = 30_000, private binMs = BIN_MS) {}

  /** `tMs` is the (shared-clock) time the frame was observed. Non-speech frames count as silence. */
  push(sourceId: string, tMs: number, speech: boolean, rms: number): void {
    let per = this.bins.get(sourceId);
    if (!per) this.bins.set(sourceId, (per = new Map()));
    const idx = Math.floor(tMs / this.binMs);
    let b = per.get(idx);
    if (!b) per.set(idx, (b = { energy: 0, frames: 0 }));
    b.frames++;
    if (speech) b.energy += rms;
    if (per.size > (this.keepMs / this.binMs) * 1.5) this.prune(tMs);
  }

  removeSource(sourceId: string): void {
    this.bins.delete(sourceId);
  }

  prune(nowMs: number): void {
    const min = Math.floor((nowMs - this.keepMs) / this.binMs);
    for (const per of this.bins.values()) for (const k of per.keys()) if (k < min) per.delete(k);
  }

  /** Mean gated RMS of the source in a bin (0 when silent). */
  private level(sourceId: string, idx: number): number {
    const b = this.bins.get(sourceId)?.get(idx);
    return b && b.frames > 0 ? b.energy / b.frames : 0;
  }

  /** Loudest source in the bin, or undefined when nobody speaks. */
  ownerOfBin(idx: number): string | undefined {
    let best: string | undefined;
    let bestLevel = 0;
    for (const id of this.bins.keys()) {
      const l = this.level(id, idx);
      if (l > bestLevel) (best = id), (bestLevel = l);
    }
    return best;
  }

  dominance(sourceId: string, fromMs: number, toMs: number): Dominance {
    const a = Math.floor(fromMs / this.binMs);
    const b = Math.floor(toMs / this.binMs);
    let voiced = 0;
    let owned = 0;
    for (let i = a; i <= b; i++) {
      const owner = this.ownerOfBin(i);
      if (!owner) continue;
      voiced++;
      if (owner === sourceId) owned++;
    }
    return { share: voiced === 0 ? 1 : owned / voiced, voiced };
  }

  /**
   * `true` when the source owns the largest share of voiced bins in the window (ties go to the smaller id), or
   * nothing is known about the window.
   */
  isDominant(sourceId: string, fromMs: number, toMs: number): boolean {
    const a = Math.floor(fromMs / this.binMs);
    const b = Math.floor(toMs / this.binMs);
    const owned = new Map<string, number>();
    let voiced = 0;
    for (let i = a; i <= b; i++) {
      const owner = this.ownerOfBin(i);
      if (!owner) continue;
      voiced++;
      owned.set(owner, (owned.get(owner) ?? 0) + 1);
    }
    if (voiced === 0) return true;
    const mine = owned.get(sourceId) ?? 0;
    for (const [id, n] of owned) if (id !== sourceId && (n > mine || (n === mine && id < sourceId))) return false;
    return true;
  }
}

export type GateEvent = {
  sourceId: string;
  segId: string;
  text: string;
  final: boolean;
  /** epoch-ms window the text covers (from the engine, or a lookback ending now) */
  t0: number;
  t1: number;
};

export type CrossTalkOptions = {
  tracker: DominanceTracker;
  now?: () => number;
  /** how long a non-dominant segment waits for the owner's text before it is let through */
  holdMs?: number;
  /** poll interval while holding */
  pollMs?: number;
  threshold?: number;
  /** ± window for text comparison */
  matchMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

type Seen = { segId: string; tokens: Set<string>; at: number };

/**
 * Decides, per transcription event, whether it is an acoustic duplicate. `admit` resolves immediately for the
 * dominant source; a non-dominant source is held (at most `holdMs`) until the owner's matching text shows up.
 * The verdict is sticky per segment id.
 */
export class CrossTalkGate {
  private seen = new Map<string, Seen[]>();
  private verdicts = new Map<string, boolean>();
  private firstSeen = new Map<string, number>();
  private readonly now: () => number;
  private readonly holdMs: number;
  private readonly pollMs: number;
  private readonly threshold: number;
  private readonly matchMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly stats = { passed: 0, dropped: 0, held: 0 };

  constructor(private o: CrossTalkOptions) {
    this.now = o.now ?? Date.now;
    this.holdMs = o.holdMs ?? 1500;
    this.pollMs = o.pollMs ?? 100;
    this.threshold = o.threshold ?? DUPLICATE_JACCARD;
    this.matchMs = o.matchMs ?? 1500;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  removeSource(sourceId: string): void {
    this.seen.delete(sourceId);
    this.o.tracker.removeSource(sourceId);
  }

  async admit(e: GateEvent): Promise<boolean> {
    const known = this.verdicts.get(e.segId);
    this.record(e);
    if (known !== undefined) return known;
    if (!this.firstSeen.has(e.segId)) this.firstSeen.set(e.segId, this.now());
    const tokens = new Set(tokenize(e.text));
    const from = Math.min(e.t0, e.t1 - 2500);
    const decide = (v: boolean): boolean => {
      this.verdicts.set(e.segId, v);
      this.firstSeen.delete(e.segId);
      this.stats[v ? 'passed' : 'dropped']++;
      this.trimVerdicts();
      return v;
    };
    if (tokens.size === 0) return decide(true);
    let held = false;
    for (;;) {
      if (this.o.tracker.isDominant(e.sourceId, from, e.t1)) return decide(true);
      if (this.matchesOwner(e, from, e.t1)) return decide(false);
      if (this.now() - this.firstSeen.get(e.segId)! >= this.holdMs) return decide(true);
      if (!held) (held = true), this.stats.held++;
      await this.sleep(this.pollMs);
      // text that arrived while we waited (including newer interims of this very segment) is already recorded
      const latest = this.latestTokens(e.sourceId, e.segId);
      if (latest) for (const t of latest) tokens.add(t);
    }
  }

  private latestTokens(sourceId: string, segId: string): Set<string> | undefined {
    return this.seen.get(sourceId)?.find((s) => s.segId === segId)?.tokens;
  }

  private record(e: GateEvent): void {
    let list = this.seen.get(e.sourceId);
    if (!list) this.seen.set(e.sourceId, (list = []));
    const at = this.now();
    const tokens = new Set(tokenize(e.text));
    const i = list.findIndex((s) => s.segId === e.segId);
    if (i >= 0) list[i] = { segId: e.segId, tokens, at };
    else list.push({ segId: e.segId, tokens, at });
    const cutoff = at - 20_000;
    while (list.length && list[0]!.at < cutoff) list.shift();
  }

  private trimVerdicts(): void {
    if (this.verdicts.size > 2000) for (const k of [...this.verdicts.keys()].slice(0, 1000)) this.verdicts.delete(k);
  }

  /** Does a source that is louder than `e.sourceId` in the window have text similar to `e` around the same time? */
  private matchesOwner(e: GateEvent, from: number, to: number): boolean {
    const mine = this.latestTokens(e.sourceId, e.segId);
    if (!mine || mine.size === 0) return false;
    const mineShare = this.o.tracker.dominance(e.sourceId, from, to).share;
    for (const [other, list] of this.seen) {
      if (other === e.sourceId) continue;
      if (this.o.tracker.dominance(other, from, to).share <= mineShare) continue;
      const near = list.filter((s) => s.at >= from - this.matchMs && s.at <= to + this.matchMs + this.pollMs * 2 + 200);
      if (near.length === 0) continue;
      const merged = new Set<string>();
      for (const s of near) {
        for (const t of s.tokens) merged.add(t);
        if (jaccard(mine, s.tokens) > this.threshold) return true;
      }
      if (near.length > 1 && jaccard(mine, merged) > this.threshold) return true;
    }
    return false;
  }
}

import type {
  RetrainActionKind,
  RetrainMonitorApi,
  RetrainTrigger,
  RollingMetrics,
  Suggestion,
  VoiceFrame,
} from '../speakers/contracts';
import type { CertaintyState } from '../types';
import { LevelTracker } from './levels';

/** the id fusion uses for the "unknown new speaker" hypothesis; never a retrain target */
export const NEW_SPEAKER_ID = 'new';

export type RetrainConfig = {
  /** rolling window: at most this many finals … */
  windowSize: number;
  /** … and none older than this (ms) */
  windowMs: number;
  /** `lowRate` at or above this counts as a bad window */
  lowRateThreshold: number;
  /** runner-up margin below this makes a segment count for `confusedPairs` */
  confusedMargin: number;
  /** same pair this often within the window ⇒ trigger `confusedPair` */
  confusedPairCount: number;
  /** manual corrections … */
  correctionCount: number;
  /** … within this many ms ⇒ trigger `corrections` */
  correctionWindowMs: number;
  /** a cluster with this much speech ⇒ trigger `newCluster` (ms) */
  clusterSpeechMs: number;
  /** pause after `later` / `dismissed` (ms) */
  cooldownMs: number;
  /** a `lowRate` evaluation point is taken after this many new finals … */
  checkpointFinals: number;
  /** … or after this many (≥ `checkpointMinFinals`) once `checkpointMinIntervalMs` passed since the previous one */
  checkpointMinFinals: number;
  checkpointMinIntervalMs: number;
  /** the newest this-many finals of an evaluation must be bad on their own (fresh-half guard) */
  freshFinals: number;
  /** effect tracking: measure `lowRateAfter` after this long … */
  effectDelayMs: number;
  /** … and at least this many finals since the round */
  effectMinFinals: number;
  /** a round helped when lowRateAfter ≤ lowRateBefore − this */
  helpedDelta: number;
  /** a level/noise change counts as "at the time certainty dropped" when it started within this many ms before the trigger */
  causeRecentMs: number;
  /** how many evaluation points `evaluations()` keeps */
  evaluationHistory: number;
};

export const DEFAULT_RETRAIN_CONFIG: RetrainConfig = {
  windowSize: 20,
  windowMs: 5 * 60_000,
  lowRateThreshold: 0.4,
  confusedMargin: 0.2,
  confusedPairCount: 5,
  correctionCount: 3,
  correctionWindowMs: 5 * 60_000,
  clusterSpeechMs: 60_000,
  cooldownMs: 10 * 60_000,
  checkpointFinals: 10,
  checkpointMinFinals: 6,
  checkpointMinIntervalMs: 5 * 60_000,
  freshFinals: 10,
  effectDelayMs: 5 * 60_000,
  effectMinFinals: 8,
  helpedDelta: 0.1,
  causeRecentMs: 2 * 60_000,
  evaluationHistory: 12,
};

export type RetrainMonitorOptions = {
  /** clock (ms), used where the API carries no time (`muteSession`); default `Date.now` */
  now?: () => number;
  config?: Partial<RetrainConfig>;
  /** share a level tracker (default: a private one fed through `recordLevel` / `feedFrame`) */
  levels?: LevelTracker;
};

/** One answered suggestion — the runtime persists these as `RetrainEvent`s. */
export type RetrainLogEntry = { suggestion: Suggestion; answer: RetrainActionKind; at: number };

/** One `lowRate` evaluation point (debug panel: the history of the rolling lowRate). */
export type RetrainEvaluation = {
  /** clock ms */
  at: number;
  /** rolling lowRate at that time and its window size */
  lowRate: number;
  windowSize: number;
  /** lowRate of the newest `freshFinals` finals of that window (fresh-half guard) */
  newestLowRate: number;
  newestSize: number;
  /** this point alone is bad: rolling lowRate and the fresh half are both ≥ the threshold */
  bad: boolean;
  /** this point and the previous one (at most two windows earlier) were both bad ⇒ trigger 1 holds */
  consecutiveBad: boolean;
};

export type RetrainStatus = {
  muted: boolean;
  /** suggestion waiting for an answer */
  pending?: Suggestion;
  /** no suggestion before this clock ms */
  cooldownUntil?: number;
};

type Rec = {
  seq: number;
  id: string;
  state: CertaintyState;
  top: string;
  runnerUp: string | undefined;
  margin: number;
  at: number;
};

type Effect = { startedAt: number; startSeq: number; before: number; speakerIds: string[]; after?: number; helped?: boolean };

const isLow = (r: Rec): boolean => r.state !== 'confident';
const lowShare = (recs: readonly Rec[]): number => (recs.length === 0 ? 0 : recs.filter(isLow).length / recs.length);
const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
const MAX_RECORDS = 200;

/**
 * §5.6 re-training suggestion. DOM-free and deterministic: every time-dependent call carries its clock ms.
 *
 * Call order the runtime follows: `recordSegment` per final non-source segment, `recordCorrection` per manual
 * reassignment, `recordLevel`/`feedFrame` for the level tracker, `recordClusterSpeech` when cluster speech totals
 * change; `evaluate(now)` after each final (and every few seconds). A returned suggestion is *pending* until
 * `answer` (or `muteSession`) — it is never returned twice.
 */
export class RetrainMonitor implements RetrainMonitorApi {
  readonly config: RetrainConfig;
  readonly levels: LevelTracker;
  private readonly clock: () => number;

  private records: Rec[] = [];
  private seq = 0;
  private corrections: number[] = [];
  private clusterMs = new Map<string, number>();
  private handledClusters = new Set<string>();

  private sinceCheckpoint = 0;
  private lastCheckpointAt: number | undefined;
  private firstFinalAt: number | undefined;
  private history: RetrainEvaluation[] = [];

  /** only evidence strictly newer than this counts for pair/corrections triggers (set when a quick round was accepted) */
  private evidenceFrom = Number.NEGATIVE_INFINITY;
  private pending: Suggestion | undefined;
  private cooldownUntil: number | undefined;
  private muted = false;
  private accepted: Suggestion | undefined;
  private effect: Effect | undefined;
  private log: RetrainLogEntry[] = [];
  private nextId = 1;

  constructor(opts: RetrainMonitorOptions = {}) {
    this.config = { ...DEFAULT_RETRAIN_CONFIG, ...opts.config };
    this.clock = opts.now ?? Date.now;
    this.levels = opts.levels ?? new LevelTracker();
  }

  // ───────────────────────────── inputs ─────────────────────────────

  recordSegment(s: {
    id: string;
    state: CertaintyState;
    top: string;
    runnerUp?: string;
    margin: number;
    at: number;
    sourceExact?: boolean;
  }): void {
    if (s.sourceExact) return;
    if (this.records.some((r) => r.id === s.id)) return;
    this.records.push({
      seq: ++this.seq,
      id: s.id,
      state: s.state,
      top: s.top,
      runnerUp: s.runnerUp,
      margin: s.margin,
      at: s.at,
    });
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS);
    this.firstFinalAt ??= s.at;
    this.sinceCheckpoint++;
  }

  recordCorrection(at: number): void {
    this.corrections.push(at);
    if (this.corrections.length > 100) this.corrections.splice(0, this.corrections.length - 100);
  }

  recordLevel(l: { at: number; speechDb?: number; noiseDb?: number }): void {
    this.levels.record(l);
  }

  /** convenience: feeds a VAD frame (wall-clock ms) to the level tracker */
  feedFrame(clockMs: number, frame: VoiceFrame): void {
    this.levels.feedFrame(clockMs, frame);
  }

  /** absolute speech total (ms) of an unenrolled cluster speaker */
  recordClusterSpeech(speakerId: string, ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.clusterMs.set(speakerId, Math.max(0, ms));
  }

  // ───────────────────────────── evaluation ─────────────────────────────

  evaluate(now: number): Suggestion | undefined {
    this.updateEffect(now);
    this.takeCheckpoint(now);
    if (this.muted || this.pending) return undefined;
    if (this.cooldownUntil !== undefined && now < this.cooldownUntil) return undefined;

    const found =
      this.clusterTrigger() ?? this.pairTrigger(now) ?? this.correctionsTrigger(now) ?? this.lowRateTrigger(now);
    if (!found) return undefined;
    const { trigger, speakerIds } = found;
    if (speakerIds.length === 0) return undefined;

    const cause = this.cause(now, trigger);
    const suggestion: Suggestion = {
      id: `rt${this.nextId++}`,
      trigger,
      speakerIds,
      cause: cause.cause,
      recommendQr: this.recommendsQr(speakerIds),
      lowRate: lowShare(this.window(now)),
      at: now,
    };
    if (cause.environment) suggestion.environment = cause.environment;
    this.pending = suggestion;
    return suggestion;
  }

  metrics(now: number): RollingMetrics {
    this.updateEffect(now);
    const win = this.window(now);
    const pairs = new Map<string, { a: string; b: string; count: number }>();
    for (const r of win) {
      const p = this.pairOf(r);
      if (!p) continue;
      const key = pairKey(p[0], p[1]);
      const hit = pairs.get(key);
      if (hit) hit.count++;
      else pairs.set(key, { a: p[0] < p[1] ? p[0] : p[1], b: p[0] < p[1] ? p[1] : p[0], count: 1 });
    }
    const out: RollingMetrics = {
      lowRate: lowShare(win),
      windowSize: win.length,
      confusedPairs: [...pairs.values()].sort((x, y) => y.count - x.count || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b))),
      corrections: this.correctionsWithin(now, Number.NEGATIVE_INFINITY),
      clusterSpeech: [...this.clusterMs]
        .map(([speakerId, ms]) => ({ speakerId, ms }))
        .sort((x, y) => y.ms - x.ms || x.speakerId.localeCompare(y.speakerId)),
    };
    if (this.effect) {
      out.lowRateBefore = this.effect.before;
      if (this.effect.after !== undefined) out.lowRateAfter = this.effect.after;
      if (this.effect.helped !== undefined) out.lastRoundHelped = this.effect.helped;
    }
    return out;
  }

  // ───────────────────────────── answers ─────────────────────────────

  answer(suggestionId: string, action: RetrainActionKind, now: number): void {
    const s = this.pending;
    if (!s || s.id !== suggestionId) return;
    this.pending = undefined;
    this.log.push({ suggestion: s, answer: action, at: now });
    if (action === 'now') {
      this.accepted = s;
      this.cooldownUntil = undefined;
      // the evidence that led here is consumed: the next suggestion needs fresh evidence
      this.evidenceFrom = now;
      this.corrections = [];
      this.history = [];
      this.sinceCheckpoint = 0;
      this.lastCheckpointAt = now;
      if (s.trigger === 'newCluster') for (const id of s.speakerIds) this.handledClusters.add(id);
    } else {
      this.cooldownUntil = now + this.config.cooldownMs;
    }
  }

  /** "Not this session": no further suggestions; a pending one is logged as dismissed */
  muteSession(): void {
    this.muted = true;
    const s = this.pending;
    if (s) {
      this.pending = undefined;
      this.log.push({ suggestion: s, answer: 'dismissed', at: this.clock() });
    }
  }

  roundFinished(now: number, speakerIds: string[]): void {
    const before = this.accepted?.lowRate ?? lowShare(this.window(now));
    this.accepted = undefined;
    this.effect = { startedAt: now, startSeq: this.seq, before, speakerIds: [...speakerIds] };
    this.evidenceFrom = Math.max(this.evidenceFrom, now);
  }

  reset(): void {
    this.records = [];
    this.seq = 0;
    this.corrections = [];
    this.clusterMs.clear();
    this.handledClusters.clear();
    this.sinceCheckpoint = 0;
    this.lastCheckpointAt = undefined;
    this.firstFinalAt = undefined;
    this.history = [];
    this.evidenceFrom = Number.NEGATIVE_INFINITY;
    this.pending = undefined;
    this.cooldownUntil = undefined;
    this.muted = false;
    this.accepted = undefined;
    this.effect = undefined;
    this.log = [];
    this.nextId = 1;
    this.levels.reset();
  }

  // ───────────────────────────── introspection ─────────────────────────────

  /** answered suggestions in order (read-only) — the runtime persists them as `RetrainEvent`s */
  events(): readonly RetrainLogEntry[] {
    return this.log;
  }

  /** the lowRate evaluation points (oldest first, bounded) for the debug panel */
  evaluations(): readonly RetrainEvaluation[] {
    return this.history;
  }

  lastEvaluation(): RetrainEvaluation | undefined {
    return this.history[this.history.length - 1];
  }

  status(): RetrainStatus {
    const s: RetrainStatus = { muted: this.muted };
    if (this.pending) s.pending = this.pending;
    if (this.cooldownUntil !== undefined) s.cooldownUntil = this.cooldownUntil;
    return s;
  }

  // ───────────────────────────── internals ─────────────────────────────

  /** the rolling window at `now`: newest `windowSize` finals not older than `windowMs` */
  private window(now: number): Rec[] {
    const from = now - this.config.windowMs;
    const out: Rec[] = [];
    for (let i = this.records.length - 1; i >= 0 && out.length < this.config.windowSize; i--) {
      const r = this.records[i];
      if (r && r.at >= from) out.push(r);
    }
    return out.reverse();
  }

  private pairOf(r: Rec): [string, string] | undefined {
    if (r.runnerUp === undefined || r.runnerUp === r.top) return undefined;
    if (r.margin >= this.config.confusedMargin) return undefined;
    if (r.top === NEW_SPEAKER_ID || r.runnerUp === NEW_SPEAKER_ID) return undefined;
    return [r.top, r.runnerUp];
  }

  /** corrections in the last `correctionWindowMs`, ignoring those at or before `floor` */
  private correctionsWithin(now: number, floor: number): number {
    const from = now - this.config.correctionWindowMs;
    return this.corrections.filter((at) => at >= from && at <= now && at > floor).length;
  }

  private takeCheckpoint(now: number): void {
    const c = this.config;
    if (this.sinceCheckpoint === 0) return;
    const reference = this.lastCheckpointAt ?? this.firstFinalAt ?? now;
    const due =
      this.sinceCheckpoint >= c.checkpointFinals ||
      (this.sinceCheckpoint >= c.checkpointMinFinals && now - reference >= c.checkpointMinIntervalMs);
    if (!due) return;
    const win = this.window(now);
    const newest = win.slice(-c.freshFinals);
    const lowRate = lowShare(win);
    const newestLowRate = lowShare(newest);
    const bad = win.length > 0 && lowRate >= c.lowRateThreshold && newestLowRate >= c.lowRateThreshold;
    const prev = this.lastEvaluation();
    const evaluation: RetrainEvaluation = {
      at: now,
      lowRate,
      windowSize: win.length,
      newestLowRate,
      newestSize: newest.length,
      bad,
      consecutiveBad: bad && prev !== undefined && prev.bad && now - prev.at <= 2 * c.windowMs,
    };
    this.history.push(evaluation);
    if (this.history.length > c.evaluationHistory) this.history.splice(0, this.history.length - c.evaluationHistory);
    this.sinceCheckpoint = 0;
    this.lastCheckpointAt = now;
  }

  private clusterTrigger(): { trigger: RetrainTrigger; speakerIds: string[] } | undefined {
    let best: { id: string; ms: number } | undefined;
    for (const [id, ms] of this.clusterMs) {
      if (ms < this.config.clusterSpeechMs || this.handledClusters.has(id)) continue;
      if (!best || ms > best.ms) best = { id, ms };
    }
    return best ? { trigger: 'newCluster', speakerIds: [best.id] } : undefined;
  }

  private pairTrigger(now: number): { trigger: RetrainTrigger; speakerIds: string[] } | undefined {
    const counts = new Map<string, { a: string; b: string; count: number }>();
    for (const r of this.window(now)) {
      if (r.at <= this.evidenceFrom) continue;
      const p = this.pairOf(r);
      if (!p) continue;
      const key = pairKey(p[0], p[1]);
      const hit = counts.get(key);
      if (hit) hit.count++;
      else counts.set(key, { a: p[0] < p[1] ? p[0] : p[1], b: p[0] < p[1] ? p[1] : p[0], count: 1 });
    }
    let best: { a: string; b: string; count: number } | undefined;
    for (const p of counts.values()) {
      if (p.count >= this.config.confusedPairCount && (!best || p.count > best.count)) best = p;
    }
    return best ? { trigger: 'confusedPair', speakerIds: [best.a, best.b] } : undefined;
  }

  private correctionsTrigger(now: number): { trigger: RetrainTrigger; speakerIds: string[] } | undefined {
    if (this.correctionsWithin(now, this.evidenceFrom) < this.config.correctionCount) return undefined;
    return { trigger: 'corrections', speakerIds: this.lowSpeakers(now) };
  }

  /**
   * trigger 1: this checkpoint and the previous one were bad (rolling lowRate and fresh half). Only the *latest*
   * checkpoint counts, and only while it is still inside the rolling window — stale evidence never fires.
   */
  private lowRateTrigger(now: number): { trigger: RetrainTrigger; speakerIds: string[] } | undefined {
    const last = this.lastEvaluation();
    if (!last || !last.consecutiveBad) return undefined;
    if (now - last.at > this.config.windowMs) return undefined;
    return { trigger: 'lowRate', speakerIds: this.lowSpeakers(now) };
  }

  /** everybody involved in uncertain/low finals of the window (top, plus the runner-up when it was a close call) */
  private lowSpeakers(now: number): string[] {
    const counts = new Map<string, number>();
    const bump = (id: string | undefined): void => {
      if (id === undefined || id === NEW_SPEAKER_ID) return;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    };
    const win = this.window(now).filter((r) => r.at > this.evidenceFrom);
    for (const r of win) {
      if (!isLow(r)) continue;
      bump(r.top);
      if (r.margin < this.config.confusedMargin) bump(r.runnerUp);
    }
    if (counts.size === 0) for (const r of win) bump(r.top);
    return [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([id]) => id);
  }

  private cause(now: number, trigger: RetrainTrigger): Pick<Suggestion, 'cause' | 'environment'> {
    const change = this.levels.compare(now);
    const recent = change.changed !== undefined && change.at !== undefined && now - change.at <= this.config.causeRecentMs;
    if (!recent || change.changed === undefined) return { cause: 'retrain' };
    return {
      cause: trigger === 'lowRate' || trigger === 'confusedPair' ? 'environment' : 'both',
      environment: change.changed,
    };
  }

  private recommendsQr(speakerIds: readonly string[]): boolean {
    const e = this.effect;
    if (!e || e.helped !== false) return false;
    return speakerIds.some((id) => e.speakerIds.includes(id));
  }

  private updateEffect(now: number): void {
    const e = this.effect;
    if (!e || e.after !== undefined) return;
    if (now - e.startedAt < this.config.effectDelayMs) return;
    const since = this.records.filter((r) => r.seq > e.startSeq);
    if (since.length < this.config.effectMinFinals) return;
    e.after = lowShare(since.slice(-this.config.windowSize));
    e.helped = e.after <= e.before - this.config.helpedDelta + 1e-9;
  }
}

export function createRetrainMonitor(opts?: RetrainMonitorOptions): RetrainMonitor {
  return new RetrainMonitor(opts);
}

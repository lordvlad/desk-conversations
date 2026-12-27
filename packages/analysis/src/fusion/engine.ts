import { newId as coreNewId } from '@dc/core';
import type { Attribution, AttributionKind, Candidate } from '@dc/core';
import { buildAttribution } from '../candidates';
import { certaintyState } from '../certainty';
import type { CertaintyState, CertaintyThresholds } from '../types';
import type {
  DebugCandidate,
  DebugTerms,
  DebugWindow,
  EmbeddingWindow,
  EnrolledSpeaker,
  FusionConfig,
  FusionDebug,
  FusionDecision,
  FusionEngineApi,
  FusionEvents,
  FusionQuery,
  Platt,
  SegmentDebug,
  SpeakerInfo,
  SpeakerKind,
  SpeechRegion,
} from '../speakers/contracts';
import { cosine, meanDirection, normalized } from '../vec';
import { buildProfileFromEmbeddings, calibrateEnrolled } from './calibration';
import { OnlineCentroid } from './centroid';
import { agglomerate } from './clustering';
import { Cooccurrence } from './cooccurrence';
import { DEFAULT_FUSION_CONFIG, FUSION_TUNING as T } from './defaults';
import { plattProb, tauFor } from './platt';

export type FusionDeps = {
  /** wall-clock ms (pending-pool expiry); default `Date.now` */
  now?: () => number;
  /** id factory for created clusters; default `newId` of `@dc/core` */
  newId?: (prefix: string) => string;
};

/** the window data the engine keeps (embedding included) */
type StoredWindow = {
  id: string;
  sourceId: string;
  regionId: number;
  t0: number;
  t1: number;
  emb: Float32Array;
  speechRatio: number;
  short: boolean;
};

type WinRec = { w: StoredWindow; consumed: boolean; forcedFor?: string };

type SourceState = {
  windows: WinRec[];
  byId: Map<string, WinRec>;
  regions: Map<number, SpeechRegion>;
  maxT1: number;
  /** previous finalized segment of this source: continuity prior */
  last?: { segmentId: string; speakerId?: string; endMs: number };
  /** end of the audio already counted by `forcedSpeechMs` */
  forcedEnd: number;
};

type Spk = {
  id: string;
  kind: SpeakerKind;
  ordinal?: number;
  /** created by the user (correction / split): never merged automatically */
  pinned?: boolean;
  model: OnlineCentroid;
  platt: Platt;
  tauAccept: number;
  speechMs: number;
  windows: number;
  segments: number;
  /** window id → speech ms credited (bounded) so a correction can take the credit back */
  ledger: Map<string, number>;
};

type SegRec = {
  id: string;
  sourceId: string;
  final: boolean;
  decision: FusionDecision;
  windows: StoredWindow[];
  /** speaker the segment is currently attributed to (counted in `segments`) */
  assigned?: string;
  /** provider-label mass this segment added */
  cooc?: { label: string; speaker: string; w: number };
};

type Pending = { w: StoredWindow; at: number };

type Scored = {
  id: string;
  kind: SpeakerKind | 'new';
  p: number;
  terms: DebugTerms;
  meanCos?: number;
  providerMapP?: number;
  contPrior?: number;
};

const effectiveMs = (w: StoredWindow): number => (w.short ? w.t1 - w.t0 : (w.t1 - w.t0) / 2) * w.speechRatio;

const store = (w: EmbeddingWindow): StoredWindow => ({
  id: w.id,
  sourceId: w.sourceId,
  regionId: w.regionId,
  t0: w.t0,
  t1: w.t1,
  emb: w.emb,
  speechRatio: w.speechRatio,
  short: w.short,
});

/** P(same speaker as the previous final) from the VAD gap: `stayNear` ≤ 150 ms, linear in log-gap down to `stayFar` at 4 s */
export function stayProbability(gapMs: number): number {
  if (gapMs <= T.gapNearMs) return T.stayNear;
  if (gapMs >= T.gapFarMs) return T.stayFar;
  const f = Math.log(gapMs / T.gapNearMs) / Math.log(T.gapFarMs / T.gapNearMs);
  return T.stayNear + (T.stayFar - T.stayNear) * f;
}

/** evidence multiplier from the window count and the tempering factor (≤ 2 windows are pulled toward uniform) */
export function windowEvidence(n: number): { nEff: number; temper: number } {
  if (n <= 0) return { nEff: 0, temper: 0 };
  return {
    nEff: Math.min(T.evidenceCap, 1 + T.evidenceStep * (n - 1)),
    temper: T.temper[Math.min(n, T.temper.length - 1)]!,
  };
}

function softmax(scores: readonly number[]): number[] {
  const max = Math.max(...scores);
  const ex = scores.map((s) => Math.exp(s - max));
  const sum = ex.reduce((a, b) => a + b, 0);
  return ex.map((e) => e / sum);
}

export class FusionEngine implements FusionEngineApi {
  readonly config: FusionConfig;

  private readonly now: () => number;
  private readonly newId: (prefix: string) => string;
  private readonly spk = new Map<string, Spk>();
  private enrolledInput: EnrolledSpeaker[] = [];
  private readonly cooc: Cooccurrence;
  private readonly sources = new Map<string, SourceState>();
  private readonly records = new Map<string, SegRec>();
  private pool: Pending[] = [];
  private poolDirty = false;
  private ordinal = 0;
  private adopted = false;
  private forced: string | undefined;
  private forcedMs = 0;
  private readonly listeners: { [K in keyof FusionEvents]?: Set<(p: FusionEvents[K]) => void> } = {};

  constructor(config: Partial<FusionConfig> = {}, deps: FusionDeps = {}) {
    this.config = {
      ...DEFAULT_FUSION_CONFIG,
      ...config,
      thresholds: { ...(config.thresholds ?? DEFAULT_FUSION_CONFIG.thresholds) },
      defaultPlatt: { ...(config.defaultPlatt ?? DEFAULT_FUSION_CONFIG.defaultPlatt) },
    };
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? coreNewId;
    this.cooc = new Cooccurrence(this.config.labelFullWeightMass);
  }

  // ───────────────────────────── configuration & speakers ─────────────────────────────

  setThresholds(t: CertaintyThresholds): void {
    this.config.thresholds = { ...t };
  }

  setEnrolled(list: EnrolledSpeaker[]): void {
    this.enrolledInput = list.slice();
    this.applyEnrolled(this.enrolledInput);
    this.poolDirty = true;
    this.emit('changed', undefined);
  }

  speakerIds(): string[] {
    return [...this.spk.keys()];
  }

  removeSpeaker(id: string): void {
    if (this.dropSpeaker(id)) this.emit('changed', undefined);
  }

  private dropSpeaker(id: string): boolean {
    if (!this.spk.has(id)) return false;
    this.spk.delete(id);
    this.cooc.removeSpeaker(id);
    for (const rec of this.records.values()) {
      if (rec.assigned === id) this.setRecord(rec, { speakerId: undefined, assigned: undefined });
      if (rec.cooc?.speaker === id) delete rec.cooc;
    }
    for (const src of this.sources.values()) if (src.last?.speakerId === id) delete src.last.speakerId;
    if (this.forced === id) this.forceSpeaker(undefined);
    this.poolDirty = true;
    return true;
  }

  mergeSpeakers(from: string, into: string): void {
    if (from === into || !this.spk.has(from) || !this.spk.has(into)) return;
    this.doMerge(from, into);
    this.emit('changed', undefined);
  }

  speakers(): SpeakerInfo[] {
    return [...this.spk.values()].map((s) => this.info(s));
  }

  debugSnapshot(): FusionDebug {
    const all = [...this.spk.values()];
    const centroidCos: FusionDebug['centroidCos'] = {};
    for (const a of all) {
      const row: Record<string, number> = {};
      for (const b of all) row[b.id] = a === b ? 1 : cosine(a.model.centroid, b.model.centroid);
      centroidCos[a.id] = row;
    }
    return {
      speakers: this.speakers(),
      cooc: this.cooc.snapshot(all.map((s) => s.id)),
      centroidCos,
      pendingWindows: this.pool.length,
    };
  }

  // ───────────────────────────── audio events ─────────────────────────────

  ingestRegion(r: SpeechRegion): void {
    const src = this.source(r.sourceId);
    src.regions.set(r.id, { ...r });
    src.maxT1 = Math.max(src.maxT1, r.t1);
    const floor = src.maxT1 - T.windowMemoryMs;
    for (const [id, reg] of src.regions) if (reg.t1 < floor) src.regions.delete(id);
  }

  ingestWindow(w: EmbeddingWindow): void {
    const src = this.source(w.sourceId);
    if (src.byId.has(w.id)) return;
    const rec: WinRec = { w: store(w), consumed: false };
    const forced = this.forced !== undefined && this.spk.has(this.forced) ? this.forced : undefined;
    if (forced !== undefined) {
      rec.forcedFor = forced;
      this.credit(forced, [rec.w], true);
      this.forcedMs += Math.max(0, w.t1 - Math.max(w.t0, src.forcedEnd)) * w.speechRatio;
      src.forcedEnd = Math.max(src.forcedEnd, w.t1);
    }
    src.windows.push(rec);
    src.byId.set(w.id, rec);
    src.maxT1 = Math.max(src.maxT1, w.t1);
    const floor = src.maxT1 - T.windowMemoryMs;
    while (src.windows.length > 0 && src.windows[0]!.w.t1 < floor) src.byId.delete(src.windows.shift()!.w.id);
    if (forced !== undefined) this.emit('changed', undefined);
  }

  forceSpeaker(speakerId: string | undefined): void {
    this.forced = speakerId !== undefined && this.spk.has(speakerId) ? speakerId : undefined;
    this.forcedMs = 0;
    for (const src of this.sources.values()) src.forcedEnd = Number.NEGATIVE_INFINITY;
  }

  forcedSpeechMs(): number {
    return this.forcedMs;
  }

  // ───────────────────────────── attribution ─────────────────────────────

  attribute(q: FusionQuery): FusionDecision {
    const existing = this.records.get(q.segmentId);
    if (existing?.final) return existing.decision;

    const src = this.source(q.sourceId);
    const wins = this.candidateWindows(src, q);
    const n = wins.length;
    const stored = wins.map((r) => r.w);
    const forcedCount = new Map<string, number>();
    for (const r of wins) {
      if (r.forcedFor !== undefined && this.spk.has(r.forcedFor)) {
        forcedCount.set(r.forcedFor, (forcedCount.get(r.forcedFor) ?? 0) + 1);
      }
    }
    let forcedSpeaker: string | undefined;
    let forcedTotal = 0;
    for (const [id, c] of forcedCount) {
      forcedTotal += c;
      if (forcedSpeaker === undefined || c > forcedCount.get(forcedSpeaker)!) forcedSpeaker = id;
    }

    const manual = forcedSpeaker !== undefined && forcedTotal * 2 >= n;
    const ev = manual ? this.manualEvaluation(q, stored, forcedSpeaker!) : this.evaluate(q, src, stored);

    let speakerId: string | undefined;
    let kind = ev.kind;
    let state = ev.state;
    let attribution = ev.attribution;
    let candidates = ev.candidates;
    let learned = manual;
    let createdSpeakerId: string | undefined;
    let credited: string | undefined = manual ? forcedSpeaker : undefined;
    let pooled = false;
    const top = attribution.top;
    speakerId = top !== 'new' && state !== 'low' ? top : undefined;

    if (q.final) {
      for (const r of wins) r.consumed = true;
      if (!manual && n > 0) {
        if (top !== 'new' && attribution.p1 >= this.config.learnMinP1) {
          learned = true;
          credited = top;
          this.credit(top, stored, false);
        } else if (
          top === 'new' &&
          attribution.p1 >= this.config.learnMinP1 &&
          n >= this.config.minWindowsForCluster
        ) {
          const created = this.createCluster(stored, {});
          createdSpeakerId = created.id;
          credited = created.id;
          learned = true;
          speakerId = created.id;
          kind = 'cluster';
          ({ attribution, candidates } = this.relabelNew(attribution, candidates, created));
          state = certaintyState(attribution, this.config.thresholds);
        } else if (top === 'new' || state === 'low' || (candidates.find((c) => c.speakerId === 'new')?.p ?? 0) >= T.poolNewP) {
          this.addPool(stored);
          pooled = true;
        }
      }
    } else {
      const prev = existing?.decision.speakerId;
      if (prev !== undefined && this.spk.has(prev) && speakerId !== prev && state !== 'confident') speakerId = prev;
    }
    const debug: SegmentDebug = {
      segmentId: q.segmentId,
      sourceId: q.sourceId,
      final: q.final,
      t0: q.t0,
      t1: q.t1,
      ...(q.providerLabel !== undefined ? { providerLabel: q.providerLabel } : {}),
      kind,
      state,
      thresholds: { ...this.config.thresholds },
      candidates,
      windows: ev.debugWindows,
      nEff: ev.nEff,
      temper: ev.temper,
      ...(ev.continuityFrom !== undefined ? { continuityFrom: ev.continuityFrom, gapMs: ev.gapMs } : {}),
      learned,
      manual,
    };
    const decision: FusionDecision = {
      kind,
      ...(speakerId !== undefined ? { speakerId } : {}),
      attribution,
      state,
      windowIds: wins.map((r) => r.w.id),
      ...(createdSpeakerId !== undefined ? { createdSpeakerId } : {}),
      debug,
    };
    const rec: SegRec = { id: q.segmentId, sourceId: q.sourceId, final: q.final, decision, windows: stored };

    if (q.final) {
      if (speakerId !== undefined) {
        rec.assigned = speakerId;
        const s = this.spk.get(speakerId);
        if (s) s.segments++;
      }
      if (q.providerLabel !== undefined && credited !== undefined && (manual || n > 0)) {
        const w = manual ? 1 : attribution.p1;
        this.cooc.add(q.providerLabel, credited, w);
        rec.cooc = { label: q.providerLabel, speaker: credited, w };
      }
      let endMs = q.t1;
      if (n > 0) {
        endMs = Math.max(...stored.map((w) => Math.max(w.t1, src.regions.get(w.regionId)?.t1 ?? w.t1)));
      }
      src.last = { segmentId: q.segmentId, ...(speakerId !== undefined ? { speakerId } : {}), endMs };
    }
    this.remember(rec);

    if (q.final) {
      this.poolDirty = this.poolDirty || pooled || learned;
      this.processPool();
      this.autoMerge();
      if (learned || createdSpeakerId !== undefined) this.emit('changed', undefined);
    }
    return this.records.get(q.segmentId)?.decision ?? decision;
  }

  segmentDebug(segmentId: string): SegmentDebug | undefined {
    return this.records.get(segmentId)?.decision.debug;
  }

  allSegmentDebug(): SegmentDebug[] {
    return [...this.records.values()].map((r) => r.decision.debug);
  }

  segmentWindows(segmentId: string): { id: string; t0: number; t1: number; emb: Float32Array }[] {
    return (this.records.get(segmentId)?.windows ?? []).map((w) => ({ id: w.id, t0: w.t0, t1: w.t1, emb: w.emb }));
  }

  // ───────────────────────────── corrections ─────────────────────────────

  correct(segmentIds: string[], speakerId: string): void {
    const recs = segmentIds.map((id) => this.records.get(id)).filter((r): r is SegRec => !!r?.final);
    if (recs.length === 0) return;
    const wins = recs.flatMap((r) => r.windows);
    let target = this.spk.get(speakerId);
    if (!target) {
      if (wins.length === 0) return;
      target = this.createCluster([], { id: speakerId, adopt: true, pinned: true });
    }
    const ids = wins.map((w) => w.id);
    this.uncredit(ids);
    this.credit(target.id, wins, true);
    this.dropFromPool(ids);
    for (const rec of recs) {
      this.reassignRecord(rec, target.id, 'manual');
      this.fixLast(rec.id, target.id);
    }
    this.poolDirty = true;
    this.processPool();
    this.autoMerge();
    this.emit('changed', undefined);
  }

  splitOff(fromSpeakerId: string, segmentIds: string[], newSpeakerId?: string): string | undefined {
    const recs = segmentIds.map((id) => this.records.get(id)).filter((r): r is SegRec => !!r?.final);
    const wins = recs.flatMap((r) => r.windows);
    if (wins.length === 0) return undefined;
    const ids = wins.map((w) => w.id);
    this.uncredit(ids);
    this.dropFromPool(ids);
    const fresh = this.createCluster(
      wins,
      newSpeakerId !== undefined
        ? { id: newSpeakerId, adopt: true, pinned: true }
        : { id: this.newId('p_'), pinned: true },
      true,
    );
    for (const rec of recs) {
      this.reassignRecord(rec, fresh.id, 'manual');
      this.fixLast(rec.id, fresh.id);
    }
    this.emit('changed', undefined);
    return fresh.id;
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  on<K extends keyof FusionEvents>(event: K, cb: (payload: FusionEvents[K]) => void): () => void {
    let set = this.listeners[event] as Set<(p: FusionEvents[K]) => void> | undefined;
    if (!set) {
      set = new Set();
      (this.listeners as Record<string, unknown>)[event] = set;
    }
    set.add(cb);
    return () => set!.delete(cb);
  }

  /** clears the streams (windows, regions, segment memory, pending pool, co-occurrence, clusters, forcing) and restores the enrolled profiles; the config stays */
  reset(): void {
    this.clearStreams();
    this.applyEnrolled(this.enrolledInput);
    this.emit('changed', undefined);
  }

  dispose(): void {
    this.clearStreams();
    this.enrolledInput = [];
    for (const k of Object.keys(this.listeners) as (keyof FusionEvents)[]) delete this.listeners[k];
  }

  // ───────────────────────────── internals: evaluation ─────────────────────────────

  private source(id: string): SourceState {
    let s = this.sources.get(id);
    if (!s) {
      s = { windows: [], byId: new Map(), regions: new Map(), maxT1: 0, forcedEnd: Number.NEGATIVE_INFINITY };
      this.sources.set(id, s);
    }
    return s;
  }

  private candidateWindows(src: SourceState, q: FusionQuery): WinRec[] {
    const lo = q.t0 - T.leadMs;
    const hi = q.t1 + T.trailMs;
    return src.windows
      .filter((r) => {
        if (r.consumed) return false;
        const c = (r.w.t0 + r.w.t1) / 2;
        if (c < lo || c > hi) return false;
        const reg = src.regions.get(r.w.regionId);
        return !reg || (reg.t0 <= hi && reg.t1 >= lo);
      })
      .sort((a, b) => a.w.t0 - b.w.t0);
  }

  private debugWindows(wins: readonly StoredWindow[]): DebugWindow[] {
    return wins.map((w) => {
      const cos: Record<string, number> = {};
      for (const s of this.spk.values()) cos[s.id] = cosine(w.emb, s.model.centroid);
      return { id: w.id, t0: w.t0, t1: w.t1, short: w.short, cos };
    });
  }

  /** forced (quick round) windows: manual, p = 1 */
  private manualEvaluation(q: FusionQuery, wins: readonly StoredWindow[], speakerId: string) {
    const s = this.spk.get(speakerId)!;
    const n = wins.length;
    const meanCos = n ? wins.reduce((a, w) => a + cosine(w.emb, s.model.centroid), 0) / n : undefined;
    const evidence: Candidate['evidence'] = { windows: n };
    if (meanCos !== undefined) {
      evidence.profileCos = meanCos;
      if (s.kind === 'cluster') evidence.clusterDist = 1 - meanCos;
    }
    if (q.providerLabel !== undefined) evidence.providerLabel = q.providerLabel;
    const cand: Candidate = { speakerId, p: 1, evidence };
    const attribution = buildAttribution([cand], 4);
    const zero: DebugTerms = { profile: 0, provider: 0, continuity: 0, prior: 0, total: 0 };
    const { nEff, temper } = windowEvidence(n);
    return {
      kind: 'manual' as AttributionKind,
      state: certaintyState(attribution, this.config.thresholds),
      attribution,
      candidates: [{ ...cand, terms: zero, kind: s.kind }] as DebugCandidate[],
      debugWindows: this.debugWindows(wins),
      nEff,
      temper,
      continuityFrom: undefined as string | undefined,
      gapMs: undefined as number | undefined,
    };
  }

  private evaluate(q: FusionQuery, src: SourceState, wins: readonly StoredWindow[]) {
    const cfg = this.config;
    const known = [...this.spk.values()];
    const K = known.length;
    const n = wins.length;
    const { nEff, temper } = windowEvidence(n);
    const label = q.providerLabel;
    const post = label !== undefined ? this.cooc.posterior(label, known.map((s) => s.id)) : undefined;
    const rho = post?.rho ?? 0;
    const termFor = (p: number): number => rho * Math.log(p * (K + 1));

    let prev: string | undefined;
    let stay: number | undefined;
    let gapMs: number | undefined;
    if (src.last?.speakerId !== undefined && this.spk.has(src.last.speakerId)) {
      prev = src.last.speakerId;
      const firstStart = n > 0 ? wins[0]!.t0 : q.t0;
      gapMs = Math.max(0, firstStart - src.last.endMs);
      stay = stayProbability(gapMs);
    }
    const contPrior = (id: string): number => {
      if (stay === undefined) return 1 / K;
      if (K === 1) return 1;
      return id === prev ? stay : (1 - stay) / (K - 1);
    };

    const scored: Scored[] = known.map((s) => {
      const meanCos = n > 0 ? wins.reduce((a, w) => a + cosine(w.emb, s.model.centroid), 0) / n : undefined;
      const profile = meanCos === undefined ? 0 : temper * nEff * (s.platt.a * meanCos + s.platt.b);
      const providerMapP = post?.p.get(s.id);
      const provider = providerMapP === undefined ? 0 : termFor(providerMapP);
      const cp = contPrior(s.id);
      const prior = Math.log(1 - cfg.newPrior);
      const continuity = Math.log(cp);
      return {
        id: s.id,
        kind: s.kind,
        p: 0,
        terms: { profile, provider, continuity, prior, total: profile + provider + continuity + prior },
        ...(meanCos !== undefined ? { meanCos } : {}),
        ...(providerMapP !== undefined ? { providerMapP } : {}),
        ...(stay !== undefined ? { contPrior: cp } : {}),
      };
    });
    const providerNew = post ? termFor(post.pNew) : 0;
    const priorNew = Math.log(cfg.newPrior);
    scored.push({
      id: 'new',
      kind: 'new',
      p: 0,
      terms: { profile: 0, provider: providerNew, continuity: 0, prior: priorNew, total: providerNew + priorNew },
      ...(post ? { providerMapP: post.pNew } : {}),
    });

    if (K === 0) scored[0]!.p = 1;
    else {
      const p = softmax(scored.map((s) => s.terms.total));
      scored.forEach((s, i) => (s.p = p[i]!));
    }
    const order = scored
      .map((s, i) => ({ s, i }))
      .sort((a, b) => b.s.p - a.s.p || a.i - b.i)
      .map((x) => x.s);

    const raw: Candidate[] = order.map((s) => {
      const evidence: Candidate['evidence'] = { windows: n };
      if (s.id !== 'new' && s.meanCos !== undefined) {
        evidence.profileCos = s.meanCos;
        if (s.kind === 'cluster') evidence.clusterDist = 1 - s.meanCos;
      }
      if (label !== undefined) evidence.providerLabel = label;
      if (s.providerMapP !== undefined) evidence.providerMapP = s.providerMapP;
      if (s.contPrior !== undefined) evidence.continuity = s.contPrior;
      return { speakerId: s.id, p: s.p, evidence };
    });
    const attribution = buildAttribution(raw, 4);
    const rawState = certaintyState(attribution, cfg.thresholds);
    const topScored = order[0]!;
    const state: CertaintyState = topScored.id === 'new' ? 'low' : rawState;

    let kind: AttributionKind;
    if (n === 0) kind = 'provider';
    else if (topScored.kind !== 'enrolled') kind = 'cluster';
    else {
      const ru = order[1]!;
      const profileAdv = topScored.terms.profile - ru.terms.profile;
      const otherAdv =
        topScored.terms.provider + topScored.terms.continuity - (ru.terms.provider + ru.terms.continuity);
      kind = profileAdv >= otherAdv ? 'profile' : 'provider';
    }

    return {
      kind,
      state,
      attribution,
      candidates: order.map((s, i) => ({ ...raw[i]!, terms: s.terms, kind: s.kind })) as DebugCandidate[],
      debugWindows: this.debugWindows(wins),
      nEff,
      temper,
      continuityFrom: prev,
      gapMs,
    };
  }

  /** the `'new'` candidate becomes the freshly created speaker */
  private relabelNew(
    attribution: Attribution,
    candidates: DebugCandidate[],
    created: Spk,
  ): { attribution: Attribution; candidates: DebugCandidate[] } {
    const rename = (c: Candidate): Candidate => (c.speakerId === 'new' ? { ...c, speakerId: created.id } : c);
    return {
      attribution: {
        ...attribution,
        candidates: attribution.candidates.map(rename),
        top: attribution.top === 'new' ? created.id : attribution.top,
      },
      candidates: candidates.map((c) => (c.speakerId === 'new' ? { ...c, speakerId: created.id, kind: 'cluster' } : c)),
    };
  }

  // ───────────────────────────── internals: speakers ─────────────────────────────

  private info(s: Spk): SpeakerInfo {
    return {
      id: s.id,
      kind: s.kind,
      ...(s.ordinal !== undefined ? { ordinal: s.ordinal } : {}),
      centroid: new Float32Array(s.model.centroid),
      platt: { ...s.platt },
      tauAccept: s.tauAccept,
      speechMs: s.speechMs,
      windows: s.windows,
      sessionSamples: s.model.sessionSize,
      segments: s.segments,
    };
  }

  private newSpeaker(id: string, kind: SpeakerKind, platt: Platt): Spk {
    const s: Spk = {
      id,
      kind,
      model: new OnlineCentroid({ maxSamples: this.config.maxSamples }),
      platt: { ...platt },
      tauAccept: tauFor(platt, T.tauAcceptP),
      speechMs: 0,
      windows: 0,
      segments: 0,
      ledger: new Map(),
    };
    this.spk.set(id, s);
    return s;
  }

  private applyEnrolled(list: readonly EnrolledSpeaker[]): void {
    const keep = new Set(list.map((e) => e.speakerId));
    for (const s of [...this.spk.values()]) {
      if (s.kind === 'enrolled' && !keep.has(s.id)) this.dropSpeaker(s.id);
    }
    const cal = calibrateEnrolled(list, this.config.defaultPlatt);
    for (const e of list) {
      const old = this.spk.get(e.speakerId);
      const c = cal[e.speakerId]!;
      const s = this.newSpeaker(e.speakerId, 'enrolled', c.platt);
      const samples =
        e.samples.length > this.config.maxSamples
          ? buildProfileFromEmbeddings(e.samples, this.config.maxSamples).samples
          : e.samples;
      for (const x of samples) s.model.addProtected(x);
      const anchor =
        samples.length === 0 ? T.anchorOnlyWeight : Math.max(T.anchorMinWeight, samples.length * T.anchorFraction);
      s.model.addProtected(normalized(e.centroid), anchor);
      s.tauAccept = c.tauAccept;
      if (old) {
        s.model.absorb(old.model, false);
        s.speechMs = old.speechMs;
        s.windows = old.windows;
        s.segments = old.segments;
        s.ledger = old.ledger;
      }
    }
  }

  private createCluster(
    wins: readonly StoredWindow[],
    opts: { id?: string; adopt?: boolean; pinned?: boolean },
    manual = false,
  ): Spk {
    let id = opts.id;
    let adopt = opts.adopt ?? false;
    const adoptable = this.config.adoptFirstClusterAs;
    if (id === undefined) {
      if (adoptable !== undefined && !this.adopted && !this.spk.has(adoptable)) {
        id = adoptable;
        adopt = true;
      } else id = this.newId('p_');
    }
    if (id === adoptable) this.adopted = true;
    const s = this.newSpeaker(id, 'cluster', this.config.defaultPlatt);
    s.ordinal = ++this.ordinal;
    if (opts.pinned) s.pinned = true;
    this.credit(id, wins, manual);
    this.poolDirty = true;
    if (!adopt) this.emit('speakerCreated', { id, ordinal: s.ordinal });
    return s;
  }

  /** credits windows as session samples of `speakerId` (`manual` = correction / quick round weight) */
  private credit(speakerId: string, wins: readonly StoredWindow[], manual: boolean): void {
    const s = this.spk.get(speakerId);
    if (!s) return;
    for (const w of wins) {
      if (s.ledger.has(w.id)) continue;
      s.model.add(w.emb, manual ? T.manualWeight : w.short ? T.shortWindowWeight : 1, w.id);
      const ms = effectiveMs(w);
      s.ledger.set(w.id, ms);
      s.speechMs += ms;
      s.windows++;
      if (s.ledger.size > T.ledgerMax) s.ledger.delete(s.ledger.keys().next().value!);
    }
  }

  /** takes the windows' samples and speech credit back from every speaker */
  private uncredit(windowIds: readonly string[]): void {
    const tags = new Set(windowIds);
    for (const s of this.spk.values()) {
      s.model.removeTagged(tags);
      for (const id of windowIds) {
        const ms = s.ledger.get(id);
        if (ms === undefined) continue;
        s.ledger.delete(id);
        s.speechMs = Math.max(0, s.speechMs - ms);
        s.windows = Math.max(0, s.windows - 1);
      }
    }
  }

  private doMerge(from: string, into: string): void {
    const a = this.spk.get(from)!;
    const b = this.spk.get(into)!;
    b.model.absorb(a.model);
    b.speechMs += a.speechMs;
    b.windows += a.windows;
    b.segments += a.segments;
    for (const [id, ms] of a.ledger) b.ledger.set(id, ms);
    this.cooc.merge(from, into);
    this.spk.delete(from);
    for (const rec of this.records.values()) {
      if (rec.assigned === from) this.setRecord(rec, { speakerId: into, assigned: into });
      if (rec.cooc?.speaker === from) rec.cooc.speaker = into;
    }
    for (const src of this.sources.values()) if (src.last?.speakerId === from) src.last.speakerId = into;
    if (this.forced === from) this.forced = into;
    this.poolDirty = true;
  }

  /** clusters whose centroids are ≥ `clusterMergeCos` merge: the later-created one into the earlier */
  private autoMerge(): void {
    for (;;) {
      const clusters = [...this.spk.values()].filter((s) => s.kind === 'cluster' && !s.pinned);
      let best: { a: Spk; b: Spk; cos: number } | undefined;
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const c = cosine(clusters[i]!.model.centroid, clusters[j]!.model.centroid);
          if (c >= T.clusterMergeCos && (!best || c > best.cos)) best = { a: clusters[i]!, b: clusters[j]!, cos: c };
        }
      }
      if (!best) return;
      const [into, from] = (best.a.ordinal ?? 0) <= (best.b.ordinal ?? 0) ? [best.a, best.b] : [best.b, best.a];
      this.doMerge(from.id, into.id);
      this.emit('speakersMerged', { from: from.id, into: into.id });
      this.emit('changed', undefined);
    }
  }

  // ───────────────────────────── internals: pending pool ─────────────────────────────

  private addPool(wins: readonly StoredWindow[]): void {
    const at = this.now();
    for (const w of wins) this.pool.push({ w, at });
    if (this.pool.length > T.poolMax) this.pool.splice(0, this.pool.length - T.poolMax);
    this.poolDirty = true;
  }

  private dropFromPool(ids: readonly string[]): void {
    const drop = new Set(ids);
    const before = this.pool.length;
    this.pool = this.pool.filter((p) => !drop.has(p.w.id));
    if (this.pool.length !== before) this.poolDirty = true;
  }

  /** online agglomerative clustering of the pending windows; absorbs matches into clusters, creates new clusters */
  private processPool(): void {
    const t = this.now();
    this.pool = this.pool.filter((p) => t - p.at <= T.poolTtlMs);
    if (!this.poolDirty) return;
    this.poolDirty = false;
    if (this.pool.length === 0) return;
    this.absorbPool();
    if (this.pool.length < T.poolMinWindows) return;

    const groups = agglomerate(
      this.pool.map((p) => p.w.emb),
      T.poolLinkCos,
    ).sort((a, b) => b.length - a.length || a[0]! - b[0]!);
    const used = new Set<number>();
    let created = false;
    for (const g of groups) {
      if (g.length < T.poolMinWindows) continue;
      const wins = g.map((i) => this.pool[i]!.w);
      const regions = new Set(wins.map((w) => `${w.sourceId}#${w.regionId}`));
      const ms = wins.reduce((a, w) => a + effectiveMs(w), 0);
      if (regions.size < T.poolMinRegions && ms < T.poolMinSpeechMs) continue;
      const centroid = meanDirection(wins.map((w) => w.emb));
      const known = [...this.spk.values()].some((s) => plattProb(s.platt, cosine(centroid, s.model.centroid)) >= T.poolKnownP);
      if (known) continue;
      this.createCluster(wins, {});
      g.forEach((i) => used.add(i));
      created = true;
    }
    if (!created) return;
    this.pool = this.pool.filter((_, i) => !used.has(i));
    this.absorbPool();
    this.emit('changed', undefined);
  }

  private absorbPool(): void {
    const clusters = [...this.spk.values()].filter((s) => s.kind === 'cluster');
    if (clusters.length === 0) return;
    const rest: Pending[] = [];
    for (const p of this.pool) {
      const sims = [...this.spk.values()].map((s) => ({ s, p: plattProb(s.platt, cosine(p.w.emb, s.model.centroid)) }));
      const best = sims.filter((x) => x.s.kind === 'cluster').sort((a, b) => b.p - a.p)[0];
      const clash = best && sims.some((x) => x.s !== best.s && x.p >= T.absorbOtherP);
      if (best && best.p >= this.config.learnMinP1 && !clash) this.credit(best.s.id, [p.w], false);
      else rest.push(p);
    }
    this.pool = rest;
  }

  // ───────────────────────────── internals: records ─────────────────────────────

  private remember(rec: SegRec): void {
    this.records.delete(rec.id);
    this.records.set(rec.id, rec);
    while (this.records.size > T.segmentMemory) this.records.delete(this.records.keys().next().value!);
  }

  /** replaces the stored decision's speaker (and `assigned`) keeping everything else */
  private setRecord(rec: SegRec, change: { speakerId: string | undefined; assigned: string | undefined }): void {
    const { speakerId: _old, ...rest } = rec.decision;
    rec.decision = { ...rest, ...(change.speakerId !== undefined ? { speakerId: change.speakerId } : {}) };
    if (change.assigned !== undefined) rec.assigned = change.assigned;
    else delete rec.assigned;
  }

  /** user decision: the segment now belongs to `speakerId` (bookkeeping of counts / label mass / stored decision) */
  private reassignRecord(rec: SegRec, speakerId: string, kind: AttributionKind): void {
    const oldSpeaker = rec.assigned !== undefined ? this.spk.get(rec.assigned) : undefined;
    if (oldSpeaker) oldSpeaker.segments = Math.max(0, oldSpeaker.segments - 1);
    const target = this.spk.get(speakerId);
    if (target) target.segments++;
    if (rec.cooc) this.cooc.subtract(rec.cooc.label, rec.cooc.speaker, rec.cooc.w);
    const label = rec.decision.debug.providerLabel;
    if (label !== undefined) {
      this.cooc.add(label, speakerId, 1);
      rec.cooc = { label, speaker: speakerId, w: 1 };
    } else delete rec.cooc;
    rec.assigned = speakerId;
    const { speakerId: _old, ...rest } = rec.decision;
    rec.decision = {
      ...rest,
      kind,
      speakerId,
      debug: { ...rec.decision.debug, kind, learned: true, manual: true },
    };
  }

  private fixLast(segmentId: string, speakerId: string): void {
    for (const src of this.sources.values()) if (src.last?.segmentId === segmentId) src.last.speakerId = speakerId;
  }

  private clearStreams(): void {
    this.spk.clear();
    this.sources.clear();
    this.records.clear();
    this.pool = [];
    this.poolDirty = false;
    this.cooc.clear();
    this.ordinal = 0;
    this.adopted = false;
    this.forced = undefined;
    this.forcedMs = 0;
  }

  private emit<K extends keyof FusionEvents>(event: K, payload: FusionEvents[K]): void {
    const set = this.listeners[event] as Set<(p: FusionEvents[K]) => void> | undefined;
    if (set) for (const cb of [...set]) cb(payload);
  }
}

/** engine with the default config overlaid by `config`; `deps` makes time and id generation injectable (tests) */
export function createFusionEngine(config?: Partial<FusionConfig>, deps?: FusionDeps): FusionEngine {
  return new FusionEngine(config, deps);
}

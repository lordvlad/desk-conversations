import { EnvelopeBank } from './envelope';
import { containment, matchMask, tokenize } from './similarity';

/**
 * Cross-talk de-duplication (DESIGN §5.7 "Cross-talk / bleed"). Every source (host mic, guest phones, tab audio)
 * may hear every speaker. The filter looks at what each source *transcribed* and how loud each source was on a
 * shared capture clock, and decides which copy of an utterance is the owner's and which is bleed:
 *
 *  - acoustic evidence: who was louder in the segment's window and whether the two envelopes move together
 *    (cross-correlation with a learned per-pair lag) — "these two microphones heard the same sound";
 *  - text evidence: fuzzy, order-preserving containment of the candidate in everything the other source said in
 *    the window (handles substrings, split and merged segments, wording variants, umlauts);
 *  - verdicts are not sticky for text that is still changing: a segment that was already shown is retracted when
 *    the owner's text arrives later, and interims that stop looking like a duplicate come back.
 */

export type DedupStrength = 'off' | 'normal' | 'strict';
export const DEDUP_STRENGTHS: readonly DedupStrength[] = ['off', 'normal', 'strict'];

export type DedupEvent = {
  sourceId: string;
  segId: string;
  text: string;
  final: boolean;
  /** capture-time epoch ms the text covers */
  t0: number;
  t1: number;
};

export type DedupReason = 'text' | 'audio+text' | 'audio';

export type DedupDecision = {
  /** epoch ms (filter clock) */
  at: number;
  kind: 'dropped' | 'retracted';
  segId: string;
  sourceId: string;
  text: string;
  final: boolean;
  /** the source whose copy wins */
  ownerSourceId: string;
  ownerText: string;
  reason: DedupReason;
  /** fraction of the dropped text contained in the owner's text */
  cover: number;
  corr: number;
  lagMs: number;
  /** share of the window's voiced bins owned by the owner / by the dropped source */
  ownerShare: number;
  loserShare: number;
};

type Params = {
  /** time slack when pairing segments of different sources */
  slackMs: number;
  /** containment needed with no acoustic support */
  textOnly: number;
  /** containment needed when the envelopes correlate (>= `corrMid`) */
  textAudio: number;
  corrMid: number;
  /** correlation sufficient on its own when the owner is clearly louder (0 = never) */
  corrOnly: number;
  /** fewer tokens than this need acoustic support */
  minTokens: number;
  /** how long a segment of unclear ownership waits for the other microphone's text */
  holdMs: number;
  /** same, when the envelopes show it is very probably bleed of a louder source */
  holdLongMs: number;
};

const PARAMS: Record<Exclude<DedupStrength, 'off'>, Params> = {
  normal: { slackMs: 1000, textOnly: 0.78, textAudio: 0.5, corrMid: 0.5, corrOnly: 0, minTokens: 3, holdMs: 900, holdLongMs: 2200 },
  strict: { slackMs: 1800, textOnly: 0.6, textAudio: 0.34, corrMid: 0.4, corrOnly: 0.8, minTokens: 2, holdMs: 1300, holdLongMs: 3200 },
};

/** margin of voiced-bin ownership that makes a source "clearly louder" */
const CLEAR = 0.25;
/** minimum voiced bins (50 ms each) before acoustic ownership means anything */
const MIN_VOICED = 3;
const KEEP_MS = 40_000;

type Seg = {
  id: string;
  src: string;
  text: string;
  tokens: string[];
  t0: number;
  t1: number;
  final: boolean;
  status: 'pending' | 'shown' | 'dropped';
  firstAt: number;
  touchedAt: number;
};

type Verdict = {
  loser: boolean;
  /** ms the segment may still wait for the owner's text (0 = show now) */
  hold: number;
  why?: Omit<DedupDecision, 'at' | 'kind' | 'segId' | 'sourceId' | 'text' | 'final'>;
};

export type DedupOptions = {
  bank: EnvelopeBank;
  strength?: DedupStrength;
  now?: () => number;
  /** higher wins ties when the acoustics cannot tell (guest phone > host mic > tab audio) */
  priority?: (sourceId: string) => number;
  /** segments that were already shown but turned out to be duplicates */
  onRetract?: (segIds: string[]) => void;
  onDecision?: (d: DedupDecision) => void;
};

export class DedupFilter {
  private segs = new Map<string, Seg>();
  private pending = new Map<string, (keep: boolean) => void>();
  /** per source: smoothed delay between the audio a first text event covers and its arrival (engine latency) */
  private latency = new Map<string, number>();
  private strength: DedupStrength;
  private readonly now: () => number;
  readonly stats = { passed: 0, dropped: 0, retracted: 0, held: 0 };

  constructor(private o: DedupOptions) {
    this.strength = o.strength ?? 'normal';
    this.now = o.now ?? Date.now;
  }

  setStrength(s: DedupStrength): void {
    this.strength = s;
    if (s === 'off') this.releaseAll(true);
  }

  getStrength(): DedupStrength {
    return this.strength;
  }

  removeSource(sourceId: string): void {
    this.o.bank.removeSource(sourceId);
    this.latency.delete(sourceId);
    for (const [id, seg] of this.segs) {
      if (seg.src !== sourceId) continue;
      this.segs.delete(id);
      this.pending.get(id)?.(true);
      this.pending.delete(id);
    }
  }

  /** Resolves `true` when the event should enter the transcript. May wait (bounded, see `waitFor`) for the owner's text. */
  admit(e: DedupEvent): Promise<boolean> {
    if (this.strength === 'off') return Promise.resolve(true);
    const now = this.now();
    const prev = this.segs.get(e.segId);
    const seg: Seg = {
      id: e.segId,
      src: e.sourceId,
      text: e.text,
      tokens: tokenize(e.text),
      t0: e.t0,
      t1: Math.max(e.t1, e.t0),
      final: e.final,
      status: prev?.status ?? 'pending',
      firstAt: prev?.firstAt ?? now,
      touchedAt: now,
    };
    this.segs.set(seg.id, seg);
    if (!prev) {
      const lat = Math.max(0, Math.min(10_000, now - seg.t1));
      const cur = this.latency.get(seg.src);
      this.latency.set(seg.src, cur === undefined ? lat : cur * 0.7 + lat * 0.3);
    }
    this.prune(now);
    if (seg.tokens.length === 0) return Promise.resolve(this.settle(seg, true));
    // a finalised duplicate stays dropped; interims may come back
    if (prev?.status === 'dropped' && prev.final) return Promise.resolve(false);
    const verdict = this.judge(seg);
    this.sweep(seg);
    if (verdict.loser) return Promise.resolve(this.drop(seg, verdict, seg.status === 'shown'));
    if (verdict.hold > now - seg.firstAt && seg.status !== 'shown') {
      seg.status = 'pending';
      this.stats.held++;
      return new Promise<boolean>((resolve) => this.pending.set(seg.id, resolve));
    }
    return Promise.resolve(this.settle(seg, true));
  }

  /** Re-evaluates held segments (call every ~100 ms). Held segments are released when their wait is over. */
  tick(): void {
    if (this.pending.size === 0) return;
    const now = this.now();
    for (const [id, resolve] of [...this.pending]) {
      const seg = this.segs.get(id);
      if (!seg) continue;
      const v = this.judge(seg);
      if (v.loser) {
        this.pending.delete(id);
        resolve(this.drop(seg, v, false));
      } else if (v.hold <= now - seg.firstAt) {
        this.pending.delete(id);
        resolve(this.settle(seg, true));
      }
    }
  }

  // ───────────────────────── internals ─────────────────────────

  private params(): Params {
    return PARAMS[this.strength === 'strict' ? 'strict' : 'normal'];
  }

  private settle(seg: Seg, keep: boolean): boolean {
    seg.status = keep ? 'shown' : 'dropped';
    if (keep) this.stats.passed++;
    return keep;
  }

  private drop(seg: Seg, v: Verdict, wasShown: boolean): false {
    const first = seg.status !== 'dropped';
    seg.status = 'dropped';
    if (first || wasShown) {
      const kind = wasShown ? 'retracted' : 'dropped';
      this.stats[kind]++;
      if (wasShown) this.o.onRetract?.([seg.id]);
      if (v.why) {
        this.o.onDecision?.({ at: this.now(), kind, segId: seg.id, sourceId: seg.src, text: seg.text, final: seg.final, ...v.why });
      }
    }
    return false;
  }

  /** A new text may reveal that other sources' already shown (or held) segments were bleed. */
  private sweep(seg: Seg): void {
    const p = this.params();
    for (const other of this.segs.values()) {
      if (other.src === seg.src || other.status === 'dropped') continue;
      if (other.t1 < seg.t0 - p.slackMs || other.t0 > seg.t1 + p.slackMs) continue;
      const v = this.judge(other);
      if (!v.loser) continue;
      const resolve = this.pending.get(other.id);
      if (resolve) {
        this.pending.delete(other.id);
        resolve(this.drop(other, v, false));
      } else this.drop(other, v, other.status === 'shown');
    }
  }

  private releaseAll(keep: boolean): void {
    for (const [id, r] of this.pending) {
      const s = this.segs.get(id);
      if (s) s.status = 'shown';
      r(keep);
    }
    this.pending.clear();
  }

  private prune(now: number): void {
    if (this.segs.size < 64) return;
    for (const [id, s] of this.segs) if (now - s.touchedAt > KEEP_MS && !this.pending.has(id)) this.segs.delete(id);
  }

  private rank(src: string, tokens: number, final: boolean): [number, number, number, string] {
    return [this.o.priority?.(src) ?? 0, tokens, final ? 1 : 0, src];
  }

  /** `true` when (src a, ...) outranks b. The order is total, so exactly one side of a tie loses. */
  private outranks(a: [number, number, number, string], b: [number, number, number, string]): boolean {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
    return a[3] < b[3];
  }

  /**
   * Who owns the window? Speakers overlap, so a second voice on `a`'s microphone can dominate part of the window.
   * Ownership is judged on the whole window, its first and its last second: when those disagree about who is
   * louder the answer is "unclear" (diff 0) and the ranking decides; the correlation is the highest of the three.
   */
  private acoustics(a: string, b: string, from: number, to: number): { known: boolean; diff: number; corr: number; lagMs: number; shareA: number; shareB: number } {
    const bank = this.o.bank;
    const whole = bank.compare(a, b, from, to);
    const parts = [whole];
    if (to - from > 1600) parts.push(bank.compare(a, b, from, from + 1000), bank.compare(a, b, to - 1000, to));
    const known = parts.filter((p) => p.voiced >= MIN_VOICED);
    const corr = Math.max(...parts.map((p) => p.corr));
    if (known.length === 0) return { known: false, diff: 0, corr, lagMs: whole.lagMs, shareA: 0, shareB: 0 };
    const d = (p: (typeof parts)[number]) => p.shareB - p.shareA;
    const bOwns = known.some((p) => d(p) >= CLEAR);
    const aOwns = known.some((p) => d(p) <= -CLEAR);
    // disagreement between the parts: only a lopsided whole window settles it, otherwise it is a tie
    if (bOwns && aOwns) return { known: true, diff: Math.abs(d(whole)) >= 0.5 && whole.voiced >= MIN_VOICED ? d(whole) : 0, corr, lagMs: whole.lagMs, shareA: whole.shareA, shareB: whole.shareB };
    const best = known.reduce((x, y) => (Math.abs(d(y)) > Math.abs(d(x)) ? y : x));
    return { known: true, diff: d(best), corr, lagMs: whole.lagMs, shareA: best.shareA, shareB: best.shareB };
  }

  /** How long to wait for `owner`'s text: its observed engine latency plus a margin (final-only engines are slow). */
  private waitFor(owner: string): number {
    const lat = this.latency.get(owner);
    return Math.min(7000, Math.max(this.params().holdLongMs, lat === undefined ? 0 : lat * 1.3 + 500));
  }

  /** Is `z` bleed of what some other source transcribed around the same time? */
  private judge(z: Seg): Verdict {
    const p = this.params();
    const from = Math.min(z.t0, z.t1 - 1500);
    const to = Math.max(z.t1, z.t0 + 600);
    const bySrc = new Map<string, Seg[]>();
    for (const o of this.segs.values()) {
      if (o.src === z.src) continue;
      if (o.t1 < from - p.slackMs || o.t0 > to + p.slackMs) continue;
      let l = bySrc.get(o.src);
      if (!l) bySrc.set(o.src, (l = []));
      l.push(o);
    }
    let hold = 0;
    // owners whose text covers part of `z` (a chunk can merge words that two other microphones transcribed separately)
    const partial: { src: string; text: string; mask: boolean[]; corr: number; lagMs: number; ownerShare: number; loserShare: number; audio: boolean }[] = [];
    // also consider sources with no text yet but which are clearly louder (the owner's engine may still be thinking)
    const candidates = new Set<string>([...bySrc.keys(), ...this.o.bank.sources().filter((s) => s !== z.src)]);
    for (const src of candidates) {
      const segs = (bySrc.get(src) ?? []).sort((a, b) => a.t0 - b.t0);
      const ref = segs.flatMap((s) => s.tokens);
      const cover = ref.length ? containment(z.tokens, ref) : 0;
      const ac = this.acoustics(z.src, src, from, to);
      const known = ac.known;
      const diff = ac.diff;
      const ownerRank = this.rank(src, ref.length, segs.some((s) => s.final));
      const myRank = this.rank(z.src, z.tokens.length, z.final);
      // does `src` own the window? (clearly louder, or a tie that the ranking settles)
      const owns = known ? diff >= CLEAR || (Math.abs(diff) < CLEAR && this.outranks(ownerRank, myRank)) : this.outranks(ownerRank, myRank);
      if (!owns) continue;
      if (ref.length === 0) {
        // louder source, no text yet: wait a little when the envelopes move together
        if (known && diff >= CLEAR && ac.corr >= p.corrMid - 0.15) hold = Math.max(hold, this.waitFor(src));
        continue;
      }
      const corrOk = known && ac.corr >= p.corrMid;
      const shortOk = z.tokens.length >= p.minTokens;
      let reason: DedupReason | undefined;
      if (corrOk && cover >= p.textAudio && (shortOk || ac.corr >= 0.6)) reason = 'audio+text';
      else if (!shortOk && corrOk && cover >= 0.99) reason = 'audio+text';
      else if (shortOk && cover >= p.textOnly) reason = known && corrOk ? 'audio+text' : 'text';
      else if (p.corrOnly > 0 && known && diff >= 0.5 && ac.corr >= p.corrOnly) reason = 'audio';
      // an interim that only loses a tie is held back until its final decides (the owner's copy may be the interim)
      if (reason && !z.final && !(known && Math.abs(diff) >= CLEAR)) {
        hold = Math.max(hold, p.holdMs);
        continue;
      }
      if (reason) {
        return {
          loser: true,
          hold: 0,
          why: {
            ownerSourceId: src,
            ownerText: segs.map((s) => s.text).join(' '),
            reason,
            cover,
            corr: ac.corr,
            lagMs: ac.lagMs,
            ownerShare: ac.shareB,
            loserShare: ac.shareA,
          },
        };
      }
      if (ref.length > 0 && z.tokens.length >= 4) {
        partial.push({ src, text: segs.map((x) => x.text).join(' '), mask: matchMask(z.tokens, ref), corr: ac.corr, lagMs: ac.lagMs, ownerShare: ac.shareB, loserShare: ac.shareA, audio: corrOk });
      }
      // the owner is louder and correlated but its text does not (yet) cover ours: its recogniser may still be catching up
      if (known && diff >= CLEAR && ac.corr >= p.corrMid && cover < p.textAudio && !z.final) {
        // very probably bleed (clearly louder elsewhere, same envelope): too little text to tell yet, keep waiting
        const strong = diff >= 0.5 && ac.corr >= 0.7;
        hold = Math.max(hold, strong ? Math.min(8000, this.waitFor(src) * 2) : this.waitFor(src));
      }
    }
    if (partial.length >= 2) {
      const union = z.tokens.map((_, i) => partial.some((x) => x.mask[i]));
      const covered = union.filter(Boolean).length / z.tokens.length;
      const audio = partial.every((x) => x.audio);
      if (covered >= (audio ? p.textAudio + 0.1 : p.textOnly) && (z.final || audio)) {
        const lead = partial.reduce((x, y) => (y.mask.filter(Boolean).length > x.mask.filter(Boolean).length ? y : x));
        return {
          loser: true,
          hold: 0,
          why: { ownerSourceId: lead.src, ownerText: partial.map((x) => x.text).join(' + '), reason: audio ? 'audio+text' : 'text', cover: covered, corr: lead.corr, lagMs: lead.lagMs, ownerShare: lead.ownerShare, loserShare: lead.loserShare },
        };
      }
    }
    return { loser: false, hold };
  }
}

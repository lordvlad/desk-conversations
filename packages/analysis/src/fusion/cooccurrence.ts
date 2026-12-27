import type { CoocMatrix } from '../speakers/contracts';
import { FUSION_TUNING } from './defaults';

export type LabelPosterior = {
  /** Dirichlet-smoothed P(speaker | label) per known speaker */
  p: Map<string, number>;
  /** smoothed P('new' | label) */
  pNew: number;
  /** total mass of the label over the known speakers */
  total: number;
  /** evidence weight of the label term: min(1, total / labelFullWeightMass) */
  rho: number;
};

/**
 * Provider-label ↔ speaker co-occurrence mass (DESIGN §5.2). Mass is weighted by the embedding confidence of the
 * decision that taught it (+1 for manual corrections). Labels are used verbatim — the runtime namespaces them when
 * several sources/engines can emit the same label.
 */
export class Cooccurrence {
  private readonly m = new Map<string, Map<string, number>>();

  constructor(
    private readonly fullWeightMass: number,
    private readonly alpha: number = FUSION_TUNING.providerAlpha,
  ) {}

  add(label: string, speakerId: string, weight: number): void {
    if (!(weight > 0)) return;
    let row = this.m.get(label);
    if (!row) this.m.set(label, (row = new Map()));
    row.set(speakerId, (row.get(speakerId) ?? 0) + weight);
  }

  /** takes mass back (clamped at 0; empty cells are dropped) */
  subtract(label: string, speakerId: string, weight: number): void {
    const row = this.m.get(label);
    const cur = row?.get(speakerId);
    if (!row || cur === undefined) return;
    const next = cur - weight;
    if (next > 1e-9) row.set(speakerId, next);
    else row.delete(speakerId);
    if (row.size === 0) this.m.delete(label);
  }

  mass(label: string, speakerId: string): number {
    return this.m.get(label)?.get(speakerId) ?? 0;
  }

  /** moves all of `from`'s mass onto `into` */
  merge(from: string, into: string): void {
    for (const [label, row] of this.m) {
      const w = row.get(from);
      if (w === undefined) continue;
      row.delete(from);
      row.set(into, (row.get(into) ?? 0) + w);
      if (row.size === 0) this.m.delete(label);
    }
  }

  removeSpeaker(speakerId: string): void {
    for (const [label, row] of this.m) {
      row.delete(speakerId);
      if (row.size === 0) this.m.delete(label);
    }
  }

  clear(): void {
    this.m.clear();
  }

  /** `P(s|label) = (M[label][s] + α) / (Σ_s M[label][s] + α·(|S|+1))`, `'new'` owns one α slot */
  posterior(label: string, speakerIds: readonly string[]): LabelPosterior {
    const row = this.m.get(label);
    let total = 0;
    for (const id of speakerIds) total += row?.get(id) ?? 0;
    const denom = total + this.alpha * (speakerIds.length + 1);
    const p = new Map<string, number>();
    for (const id of speakerIds) p.set(id, ((row?.get(id) ?? 0) + this.alpha) / denom);
    return {
      p,
      pNew: this.alpha / denom,
      total,
      rho: Math.min(1, total / Math.max(1e-9, this.fullWeightMass)),
    };
  }

  /** the matrix for the debug view; `p` is the smoothed posterior over `speakerIds` that fusion actually uses */
  snapshot(speakerIds: readonly string[]): CoocMatrix {
    const labels = [...this.m.keys()].sort();
    const mass: CoocMatrix['mass'] = {};
    const p: CoocMatrix['p'] = {};
    for (const label of labels) {
      const post = this.posterior(label, speakerIds);
      mass[label] = {};
      p[label] = {};
      for (const id of speakerIds) {
        mass[label]![id] = this.mass(label, id);
        p[label]![id] = post.p.get(id) ?? 0;
      }
    }
    return { labels, speakers: [...speakerIds], mass, p };
  }
}

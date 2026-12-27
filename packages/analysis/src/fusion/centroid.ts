import { normalized } from '../vec';
import { FUSION_TUNING } from './defaults';

type Sample = { emb: Float32Array; weight: number; tag?: string };

export type OnlineCentroidOptions = {
  /** cap on the number of samples (protected + session); protected samples are never evicted before session samples */
  maxSamples: number;
  /** multiplier applied to every existing session sample when a new one arrives (recency weighting) */
  decay?: number;
};

/**
 * A speaker's centroid as a bounded, recency-weighted mean direction of unit embeddings.
 *  - protected samples (enrollment) keep their weight and are only evicted if there are no session samples left;
 *  - session samples decay by `decay` per newly added session sample and the oldest ones go first when the cap is hit;
 *  - session samples can carry a `tag` (the window id) so a correction can take them back out.
 */
export class OnlineCentroid {
  private readonly maxSamples: number;
  private readonly decay: number;
  private readonly fixed: Sample[] = [];
  private session: Sample[] = [];
  private cache: Float32Array | undefined;

  constructor(opts: OnlineCentroidOptions) {
    this.maxSamples = opts.maxSamples;
    this.decay = opts.decay ?? FUSION_TUNING.sessionDecay;
  }

  /** enrollment sample (or the profile centroid anchor): fixed weight, protected from eviction */
  addProtected(emb: Float32Array, weight = 1): void {
    this.fixed.push({ emb, weight });
    this.cache = undefined;
  }

  /** session sample: decays the existing session samples, then evicts the oldest ones above the cap */
  add(emb: Float32Array, weight = 1, tag?: string): void {
    for (const s of this.session) s.weight *= this.decay;
    this.session.push(tag === undefined ? { emb, weight } : { emb, weight, tag });
    this.trim();
  }

  /** removes the session samples with these tags; returns how many were removed */
  removeTagged(tags: ReadonlySet<string>): number {
    const before = this.session.length;
    this.session = this.session.filter((s) => s.tag === undefined || !tags.has(s.tag));
    const removed = before - this.session.length;
    if (removed > 0) this.cache = undefined;
    return removed;
  }

  /**
   * takes over the samples of `other` as session samples (weights and tags kept): all of them when speakers merge,
   * only its session samples (`includeProtected = false`) when an enrolled set is replaced mid-session
   */
  absorb(other: OnlineCentroid, includeProtected = true): void {
    for (const s of includeProtected ? [...other.fixed, ...other.session] : other.session) this.session.push({ ...s });
    this.trim();
  }

  private trim(): void {
    const cap = Math.max(FUSION_TUNING.minSessionSamples, this.maxSamples - this.fixed.length);
    if (this.session.length > cap) this.session.splice(0, this.session.length - cap);
    this.cache = undefined;
  }

  get protectedSize(): number {
    return this.fixed.length;
  }

  get sessionSize(): number {
    return this.session.length;
  }

  get size(): number {
    return this.fixed.length + this.session.length;
  }

  /** L2-normalised weighted mean direction (zero vector when empty); cached until the next mutation. Do not mutate. */
  get centroid(): Float32Array {
    if (this.cache) return this.cache;
    const all = [...this.fixed, ...this.session];
    const dim = all[0]?.emb.length ?? 0;
    const sum = new Float32Array(dim);
    for (const s of all) {
      for (let i = 0; i < dim; i++) sum[i]! += s.weight * s.emb[i]!;
    }
    this.cache = normalized(sum);
    return this.cache;
  }
}

/** Deterministic synthetic-embedding helpers for the fusion tests (not exported from the package). */
import type { EmbeddingWindow, EnrolledSpeaker, FusionConfig, FusionDecision, SpeechRegion } from '../speakers/contracts';
import { normalized } from '../vec';
import { buildProfileFromEmbeddings } from './calibration';
import { createFusionEngine, type FusionEngine } from './engine';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Synth {
  private readonly rng: () => number;
  constructor(
    seed: number,
    readonly dim = 256,
  ) {
    this.rng = mulberry32(seed);
  }

  gauss(): number {
    const u = Math.max(1e-12, this.rng());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rng());
  }

  /** random-direction unit vector */
  proto(): Float32Array {
    const v = new Float32Array(this.dim);
    for (let i = 0; i < this.dim; i++) v[i] = this.gauss();
    return normalized(v);
  }

  /** unit vector at noise level σ (‖noise‖ ≈ σ) around `proto`: cos(sample, proto) ≈ 1/√(1+σ²) */
  sample(proto: Float32Array, sigma = 0.8): Float32Array {
    const v = new Float32Array(this.dim);
    const s = sigma / Math.sqrt(this.dim);
    for (let i = 0; i < this.dim; i++) v[i] = proto[i]! + s * this.gauss();
    return normalized(v);
  }

  enrolled(speakerId: string, proto: Float32Array, count = 12, sigma = 0.8): EnrolledSpeaker {
    const embs = Array.from({ length: count }, () => this.sample(proto, sigma));
    return { speakerId, name: speakerId, ...buildProfileFromEmbeddings(embs) };
  }
}

export type Speech = { windows: EmbeddingWindow[]; region: SpeechRegion };

/** Feeds regions/windows like the pipeline (1.5 s windows, 0.75 s hop) and asks for decisions. */
export class Rig {
  readonly engine: FusionEngine;
  private regionId = 0;
  private winId = 0;
  private n = 0;
  private idSeq = 0;

  constructor(
    readonly synth: Synth,
    config?: Partial<FusionConfig>,
    readonly sourceId = 'mic',
    now: () => number = () => 1_000_000,
  ) {
    this.engine = createFusionEngine(config, { now, newId: (p) => `${p}${++this.idSeq}` });
  }

  /** speech of `proto` over `[s, e]` audio ms: one region, windows every 750 ms while a full window fits */
  speak(proto: Float32Array, s: number, e: number, opts: { sigma?: number; feed?: boolean } = {}): Speech {
    const region: SpeechRegion = { id: ++this.regionId, sourceId: this.sourceId, t0: s, t1: e, open: false };
    const windows: EmbeddingWindow[] = [];
    for (let t = s; t + 1500 <= e; t += 750) {
      windows.push({
        id: `${this.sourceId}:${++this.winId}`,
        sourceId: this.sourceId,
        regionId: region.id,
        t0: t,
        t1: t + 1500,
        emb: this.synth.sample(proto, opts.sigma ?? 0.8),
        rms: 0.1,
        speechRatio: 0.95,
        short: false,
      });
    }
    if (opts.feed !== false) this.feed({ windows, region });
    return { windows, region };
  }

  feed(sp: Speech): void {
    this.engine.ingestRegion(sp.region);
    for (const w of sp.windows) this.engine.ingestWindow(w);
  }

  /** attribute the segment that covers `sp` (t0 reported 200 ms late, as engines do) */
  ask(sp: Speech, final: boolean, extra: { id?: string; label?: string } = {}): FusionDecision {
    return this.engine.attribute({
      segmentId: extra.id ?? `seg${++this.n}`,
      sourceId: this.sourceId,
      t0: sp.region.t0 + 200,
      t1: sp.region.t1,
      final,
      ...(extra.label !== undefined ? { providerLabel: extra.label } : {}),
    });
  }

  say(proto: Float32Array, s: number, e: number, final = true, extra: { id?: string; label?: string; sigma?: number } = {}) {
    const sp = this.speak(proto, s, e, extra.sigma !== undefined ? { sigma: extra.sigma } : {});
    return { sp, d: this.ask(sp, final, extra) };
  }
}

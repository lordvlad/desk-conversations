import type { AudioSourceHandle, PcmConsumer } from '@dc/audio';
import { gateSource } from '../bleedGate';
import { DedupFilter, type DedupDecision, type DedupStrength } from '../dedup';
import { EnvelopeBank } from '../envelope';
import { tokenize } from '../similarity';
import { CrossTalkGate, DominanceTracker } from './legacyGate';

/**
 * Deterministic cross-talk simulator. Speakers talk in a room; every source (host mic, guest phones) hears every
 * speaker with some bleed gain, has its own capture-clock skew, joins at its own time and runs a streaming or a
 * chunked engine whose wording degrades with the signal-to-bleed ratio. The simulator drives the real
 * `EnvelopeBank` + `DedupFilter` (+ `gateSource`) — or the legacy gate — on a virtual clock and scores the result.
 */

export type Lang = 'en' | 'de';

export type SimSource = {
  id: string;
  kind: 'mic' | 'guest';
  /** who sits at this source (it is the "owner" of that speaker's utterances) */
  speaker: string;
  joinAt: number;
  /** ms later than true capture time that this source's audio AND its engine times land on the host clock */
  skew: number;
  /** engine time stamps vs the envelope clock (engine anchoring error) */
  textBias: number;
  engine: 'stream' | 'chunk';
};

export type SimUtt = { speaker: string; lang: Lang; text: string; start: number; dur: number; level?: number };

export type Scenario = {
  name: string;
  seed: number;
  sources: SimSource[];
  utts: SimUtt[];
  /** nominal bleed gain of a source hearing somebody else (0..1) */
  bleed: number;
  /** drive the real pre-engine gate (words in muted frames are never recognised) */
  preGate?: boolean;
};

export type Score = {
  utts: number;
  /** extra shown copies of an utterance (visible duplicates) */
  duplicates: number;
  /** utterances that someone transcribed but that are not shown at all */
  falseDrops: number;
  /** utterances shown only from a source other than the speaker's own */
  wrongOwner: number;
  /** shown segments removed again later */
  retractions: number;
  /** human-readable list of surviving duplicates (debugging aid) */
  leftovers: string[];
  decisions: DedupDecision[];
};

// ───────────────────────── deterministic helpers ─────────────────────────

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (...n: number[]): number => n.reduce((h, x) => Math.imul(h ^ (x + 0x9e3779b9), 0x85ebca6b) >>> 0, 0x811c9dc5);

export const SENTENCES: Record<Lang, string[]> = {
  en: [
    'We should move the meeting to Thursday afternoon.',
    'Could you pass me the salt please.',
    'I think the train is late again today.',
    'The quarterly numbers look better than we expected.',
    'Yes.',
    'Okay, that works for me.',
    'Did anybody send the invoice to the customer yet?',
    'Let us start with the first item on the agenda.',
    'My daughter has a recital on Friday evening.',
    'No problem, I will call them tomorrow morning.',
  ],
  de: [
    'Wir müssen das Treffen auf Donnerstag Nachmittag verschieben.',
    'Kannst du mir bitte das Salz geben.',
    'Ich glaube, der Zug hat heute schon wieder Verspätung.',
    'Die Quartalszahlen sehen besser aus als erwartet.',
    'Ja, genau.',
    'Gut, das passt für mich.',
    'Hat schon jemand die Rechnung an den Kunden geschickt?',
    'Fangen wir mit dem ersten Punkt der Tagesordnung an.',
    'Meine Tochter hat am Freitagabend ein Konzert.',
    'Kein Problem, ich rufe sie morgen früh an.',
  ],
};

const FILLER = ['well', 'then', 'also', 'right', 'schon', 'dann', 'eben', 'maybe'];

type Heard = { w: string; t0: number; t1: number };

/** words of the utterance with times in true capture time */
function wordTimes(u: SimUtt): Heard[] {
  const words = u.text.split(/\s+/).filter(Boolean);
  const total = words.reduce((s, w) => s + w.length + 1, 0);
  let t = u.start;
  return words.map((w) => {
    const d = ((w.length + 1) / total) * u.dur;
    const h = { w, t0: t, t1: t + d };
    t += d;
    return h;
  });
}

function corrupt(w: string, r: () => number, p: number, lang: Lang): string | undefined {
  if (r() >= p) return w;
  const k = r();
  if (k < 0.4) return undefined; // word lost
  if (k < 0.7) {
    // wording variant: inflection / transliteration / mishearing of the tail
    const bare = w.replace(/[.,?!]/g, '');
    if (lang === 'de' && /[äöüß]/i.test(bare)) return bare.replace(/ä/gi, 'ae').replace(/ö/gi, 'oe').replace(/ü/gi, 'ue').replace(/ß/g, 'ss');
    return bare.length > 3 ? bare.slice(0, -1) + (r() < 0.5 ? 's' : 'e') : bare;
  }
  return FILLER[Math.floor(r() * FILLER.length)]!; // substitution
}

// ───────────────────────── simulation ─────────────────────────

type Emit = { at: number; src: string; segId: string; text: string; final: boolean; t0: number; t1: number; utts: number[] };

const ENV_MS = 50;
const SPEECH_RMS = 0.15;
const AUDIBLE = 0.006;

export function buildWorld(sc: Scenario) {
  const gain = (src: SimSource, sp: string): number => {
    if (src.speaker === sp) return 1;
    return Math.min(0.95, sc.bleed * (0.75 + (hash(sc.seed, src.id.length, sp.length, src.id.charCodeAt(0), sp.charCodeAt(0)) % 50) / 100));
  };
  // shared voicing pattern of an utterance: every source sees the same shape, scaled
  const mod = (ui: number, bin: number): number => {
    const h = hash(sc.seed, ui, bin) % 1000;
    return h < 140 ? 0 : 0.35 + (h % 650) / 1000;
  };
  return { gain, mod };
}

export async function simulate(sc: Scenario, mode: 'legacy' | DedupStrength): Promise<Score> {
  const { gain, mod } = buildWorld(sc);
  const end = Math.max(...sc.utts.map((u) => u.start + u.dur)) + 8000;
  const bySrc = new Map(sc.sources.map((s) => [s.id, s]));

  // ---- virtual clock and timers
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const sleep = (ms: number) => new Promise<void>((r) => timers.push({ at: now + ms, run: r }));

  // ---- detectors under test
  const bank = new EnvelopeBank();
  const tracker = new DominanceTracker();
  const decisions: DedupDecision[] = [];
  const shown = new Map<string, { src: string; utts: number[]; since: number }>();
  let retractions = 0;
  const filter =
    mode === 'legacy'
      ? undefined
      : new DedupFilter({
          bank,
          strength: mode,
          now: () => now,
          priority: (id) => (bySrc.get(id)?.kind === 'guest' ? 2 : 1),
          onRetract: (ids) => {
            for (const id of ids) if (shown.delete(id)) retractions++;
          },
          onDecision: (d) => decisions.push(d),
        });
  const legacy = mode === 'legacy' ? new CrossTalkGate({ tracker, now: () => now + 1_000_000, sleep, holdMs: 1500, pollMs: 100 }) : undefined;

  const live = new Float32Array(320).fill(0.1);

  // ---- per-source audio path (frames go through the real pre-engine gate when requested)
  const closedAt = new Map<string, boolean[]>();
  const consumers = new Map<string, PcmConsumer>();
  for (const s of sc.sources) {
    closedAt.set(s.id, []);
    const fake = {
      id: s.id,
      subscribe: (c: PcmConsumer) => (consumers.set(s.id, c), () => consumers.delete(s.id)),
    } as unknown as AudioSourceHandle;
    const handle = sc.preGate && mode !== 'legacy' && mode !== 'off'
      ? gateSource(fake, { bank: () => bank, strength: () => mode, originMs: s.joinAt }).handle
      : fake;
    const hist = closedAt.get(s.id)!;
    // a closed gate hands the engine a different (silent) buffer than the live one
    handle.subscribe((frame) => hist.push(frame !== live));
  }

  // ---- what every source hears, per utterance (true capture time; words lost when the gate was closed are decided
  // lazily at emission time, after the simulation reached that time)
  type Plan = { src: SimSource; ui: number; words: Heard[]; r: () => number; p: number };
  const plans: Plan[] = [];
  sc.utts.forEach((u, ui) => {
    for (const s of sc.sources) {
      const g = gain(s, u.speaker);
      if (g * (u.level ?? 1) * SPEECH_RMS < AUDIBLE) continue;
      if (u.start + u.dur < s.joinAt) continue;
      const r = rng(hash(sc.seed, ui, s.id.charCodeAt(0), s.id.length));
      const p = Math.min(0.45, 0.04 + (1 - g) * 0.35);
      plans.push({ src: s, ui, words: wordTimes(u), r, p });
    }
  });

  const emits: Emit[] = [];
  const isOpen = (src: string, t: number): boolean => {
    const s = bySrc.get(src)!;
    const hist = closedAt.get(src)!;
    const idx = Math.round((t + s.skew - s.joinAt) / 20);
    return !(hist[idx] ?? false);
  };
  // recognised words per plan (gate decided later => compute emission at the moment it is due)
  const recognise = (pl: Plan, upTo: number) =>
    pl.words
      .filter((h) => h.t1 <= upTo && isOpen(pl.src.id, (h.t0 + h.t1) / 2))
      .map((h) => ({ ...h, w: corrupt(h.w, rng(hash(sc.seed, pl.ui, h.t0 | 0, pl.src.id.length)), pl.p, sc.utts[pl.ui]!.lang) }))
      .filter((h): h is Heard => h.w !== undefined);

  type Due = { at: number; run: () => void };
  const due: Due[] = [];
  for (const pl of plans) {
    const u = sc.utts[pl.ui]!;
    const s = pl.src;
    const lag = 300 + (hash(sc.seed, pl.ui, s.id.length) % 500);
    if (s.engine === 'stream') {
      const finalAt = u.start + u.dur + lag + (hash(sc.seed, pl.ui, s.id.charCodeAt(0)) % 2800);
      const split = pl.words.length > 7 && hash(sc.seed, pl.ui, s.id.charCodeAt(0) + 7) % 100 < 40;
      const parts = split ? [Math.floor(pl.words.length / 2), pl.words.length] : [pl.words.length];
      let from = 0;
      parts.forEach((to, k) => {
        const slice = pl.words.slice(from, to);
        const startT = slice[0]!.t0;
        const endT = slice[slice.length - 1]!.t1;
        const key = `${s.id}:${pl.ui}.${k}`;
        for (let t = startT + 600; t < endT; t += 600) {
          due.push({
            at: t + lag,
            run: () => {
              const ws = recognise({ ...pl, words: slice }, t);
              if (ws.length === 0) return;
              emits.push({ at: now, src: s.id, segId: key, text: ws.map((x) => x.w).join(' '), final: false, t0: startT + s.skew + s.textBias, t1: t + s.skew + s.textBias, utts: [pl.ui] });
            },
          });
        }
        due.push({
          at: Math.max(endT + lag, finalAt - (parts.length - 1 - k) * 700),
          run: () => {
            const ws = recognise({ ...pl, words: slice }, endT + 1);
            if (ws.length === 0) return;
            emits.push({ at: now, src: s.id, segId: key, text: ws.map((x) => x.w).join(' '), final: true, t0: startT + s.skew + s.textBias, t1: endT + s.skew + s.textBias, utts: [pl.ui] });
          },
        });
        from = to;
      });
    }
  }
  // chunked engines: merge neighbouring utterances (gap < 700 ms, < 6 s) into one final-only chunk, cut long ones
  for (const s of sc.sources.filter((x) => x.engine === 'chunk')) {
    const mine = plans.filter((p) => p.src === s).sort((a, b) => sc.utts[a.ui]!.start - sc.utts[b.ui]!.start);
    let group: Plan[] = [];
    const flush = () => {
      if (group.length === 0) return;
      const g = group;
      group = [];
      const words = g.flatMap((p) => p.words.map((w) => ({ ...w, ui: p.ui, p: p.p })));
      for (let i = 0; i < words.length; ) {
        const chunkStart = words[i]!.t0;
        let j = i;
        while (j < words.length && words[j]!.t1 - chunkStart < 4200 + (hash(sc.seed, i, s.id.length) % 900)) j++;
        j = Math.max(j, i + 1);
        const chunk = words.slice(i, j);
        const endT = chunk[chunk.length - 1]!.t1;
        const key = `${s.id}:c${chunk[0]!.ui}.${i}`;
        due.push({
          at: endT + 1200 + (hash(sc.seed, i, s.id.charCodeAt(0)) % 1200),
          run: () => {
            const ws = chunk
              .filter((h) => isOpen(s.id, (h.t0 + h.t1) / 2))
              .map((h) => ({ ...h, w: corrupt(h.w, rng(hash(sc.seed, h.ui, h.t0 | 0, s.id.length)), h.p, sc.utts[h.ui]!.lang) }))
              .filter((h): h is typeof h & { w: string } => h.w !== undefined);
            if (ws.length === 0) return;
            emits.push({ at: now, src: s.id, segId: key, text: ws.map((x) => x.w).join(' '), final: true, t0: chunkStart + s.skew + s.textBias, t1: endT + s.skew + s.textBias, utts: [...new Set(ws.map((x) => x.ui))] });
          },
        });
        i = j;
      }
    };
    let lastEnd = -Infinity;
    for (const p of mine) {
      const u = sc.utts[p.ui]!;
      if (group.length && (u.start - lastEnd > 700 || u.start + u.dur - sc.utts[group[0]!.ui]!.start > 6000)) flush();
      group.push(p);
      lastEnd = u.start + u.dur;
    }
    flush();
  }
  due.sort((a, b) => a.at - b.at);

  // ---- main loop
  const chains = new Map<string, Promise<void>>();
  const emitText = new Map<string, string>();
  const segUtts = new Map<string, number[]>();
  const flushMicro = async () => {
    for (let i = 0; i < 25; i++) await Promise.resolve();
  };
  const deliver = (e: Emit) => {
    const s = bySrc.get(e.src)!;
    // events as the session sees them: engine time → session clock; legacy gate additionally misreads late joiners
    const legacyShift = mode === 'legacy' ? s.joinAt : 0;
    const t0 = e.t0 - legacyShift;
    const t1 = e.t1 - legacyShift;
    const prev = chains.get(e.src) ?? Promise.resolve();
    chains.set(
      e.src,
      prev.then(async () => {
        let keep: boolean;
        if (filter) keep = await filter.admit({ sourceId: e.src, segId: e.segId, text: e.text, final: e.final, t0, t1 });
        else if (legacy) keep = await legacy.admit({ sourceId: e.src, segId: e.segId, text: e.text, final: e.final, t0: t0 + 1_000_000, t1: t1 + 1_000_000 });
        else keep = true;
        if (keep) {
          const cur = shown.get(e.segId);
          shown.set(e.segId, { src: e.src, utts: e.utts, since: cur?.since ?? now });
        }
        emitText.set(e.segId, e.text);
        segUtts.set(e.segId, e.utts);
      }),
    );
  };

  let di = 0;
  for (now = 0; now <= end + 6000; now += 10) {
    if (now % 20 === 0) {
      // frames: the pre-engine gate sees what the VAD already reported up to this instant
      for (const s of sc.sources) {
        if (now < s.joinAt) continue;
        const cons = consumers.get(s.id);
        const sample = Math.round(((now - s.joinAt) / 1000) * 16000);
        cons?.(live, sample);
      }
    }
    if (now % ENV_MS === 0) {
      for (const s of sc.sources) {
        if (now < s.joinAt) continue;
        // audio captured at `tc = now - skew` arrives (and is timestamped) at `now`
        const tc = now - s.skew;
        let level = 0;
        sc.utts.forEach((u, ui) => {
          if (tc < u.start || tc >= u.start + u.dur) return;
          const g = gain(s, u.speaker) * (u.level ?? 1);
          level = Math.max(level, g * SPEECH_RMS * mod(ui, Math.floor(tc / ENV_MS)));
        });
        const speech = level >= 0.004;
        bank.push(s.id, now, speech ? level : 0);
        if (mode === 'legacy') tracker.push(s.id, now + 1_000_000, speech, level);
      }
    }
    while (di < due.length && due[di]!.at <= now) due[di++]!.run();
    for (const e of emits.splice(0)) deliver(e);
    for (let i = 0; i < timers.length; ) {
      if (timers[i]!.at <= now) timers.splice(i, 1)[0]!.run();
      else i++;
    }
    if (now % 100 === 0) filter?.tick();
    if (now % 20 === 0) {
      await flushMicro();
    }
  }

  // ---- scoring
  // copies are counted per source: a source that split one utterance into two segments shows it once
  const covered = new Map<number, Set<string>>();
  for (const v of shown.values()) {
    for (const u of v.utts) covered.set(u, (covered.get(u) ?? new Set()).add(v.src));
  }
  const texts = emitText;
  let duplicates = 0;
  const leftovers: string[] = [];
  let falseDrops = 0;
  let wrongOwner = 0;
  sc.utts.forEach((u, ui) => {
    const c = covered.get(ui);
    const heardByOwner = plans.some((p) => p.ui === ui && p.src.speaker === u.speaker);
    const transcribed = plans.some((p) => p.ui === ui);
    if (c) {
      duplicates += c.size - 1;
      if (c.size > 1) {
        const mine = [...shown].filter(([, v]) => v.utts.includes(ui)).map(([id, v]) => `${v.src}[${texts.get(id)}]`);
        leftovers.push(`utt ${ui} "${u.text}" by ${u.speaker} @${u.start}: ${mine.join(' | ')}`);
      }
      if (![...c].some((id) => bySrc.get(id)!.speaker === u.speaker) && heardByOwner) wrongOwner++;
    } else if (transcribed && heardByOwner && tokenize(u.text).length > 0) {
      falseDrops++;
      const why = decisions
        .filter((d) => segUtts.get(d.segId)?.includes(ui) && bySrc.get(d.sourceId)!.speaker === u.speaker)
        .map((d) => `${d.kind} ${d.sourceId}[${d.text}] by ${d.ownerSourceId}[${d.ownerText}] ${d.reason} cover ${d.cover.toFixed(2)} corr ${d.corr.toFixed(2)} own ${d.ownerShare.toFixed(2)}/${d.loserShare.toFixed(2)}`);
      leftovers.push(`FALSE DROP utt ${ui} "${u.text}" by ${u.speaker} @${Math.round(u.start)}: ${why.join(' ;; ') || 'legacy'}`);
    }
  });
  return { utts: sc.utts.length, duplicates, falseDrops, wrongOwner, retractions, leftovers, decisions };
}

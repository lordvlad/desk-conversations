import { SENTENCES, rng, type Lang, type Scenario, type SimSource, type SimUtt } from './crosstalkSim';

/** `n` utterances by the given speakers; `overlap` = chance an utterance starts while the previous one is still running. */
function talk(seed: number, speakers: { id: string; lang: Lang }[], n: number, overlap = 0, quiet?: string): SimUtt[] {
  const r = rng(seed);
  const out: SimUtt[] = [];
  let t = 1000;
  let last = '';
  for (let i = 0; i < n; i++) {
    let sp = speakers[Math.floor(r() * speakers.length)]!;
    if (sp.id === last && speakers.length > 1) sp = speakers[(speakers.indexOf(sp) + 1) % speakers.length]!;
    last = sp.id;
    const text = SENTENCES[sp.lang][Math.floor(r() * SENTENCES[sp.lang].length)]!;
    const dur = Math.max(500, text.split(' ').length * 380);
    const start = out.length && r() < overlap ? Math.max(0, out[out.length - 1]!.start + 600 + r() * 600) : t;
    out.push({ speaker: sp.id, lang: sp.lang, text, start, dur, ...(quiet === sp.id ? { level: 0.5 } : {}) });
    t = Math.max(t, start + dur) + 400 + r() * 2200;
  }
  return out;
}

const src = (id: string, speaker: string, o: Partial<SimSource> = {}): SimSource => ({
  id,
  kind: id === 'host' ? 'mic' : 'guest',
  speaker,
  joinAt: 0,
  skew: 0,
  textBias: 0,
  engine: 'stream',
  ...o,
});

/** The fixed scenarios behind the before/after report. */
export const SCENARIOS: Scenario[] = [
  {
    name: '2 src, bleed .3, streaming, EN',
    seed: 1,
    bleed: 0.3,
    sources: [src('host', 'h'), src('g1', 'a')],
    utts: talk(11, [{ id: 'h', lang: 'en' }, { id: 'a', lang: 'en' }], 24),
  },
  {
    name: '2 src, bleed .5, skew 280 ms, late join, EN',
    seed: 2,
    bleed: 0.5,
    sources: [src('host', 'h'), src('g1', 'a', { skew: 280, joinAt: 25_000 })],
    utts: talk(12, [{ id: 'h', lang: 'en' }, { id: 'a', lang: 'en' }], 30),
  },
  {
    name: '3 src DE, whisper-style chunks on host, bleed .25',
    seed: 3,
    bleed: 0.25,
    sources: [src('host', 'h', { engine: 'chunk' }), src('g1', 'a', { skew: 150 }), src('g2', 'b', { skew: 90, joinAt: 15_000 })],
    utts: talk(13, [{ id: 'h', lang: 'de' }, { id: 'a', lang: 'de' }, { id: 'b', lang: 'de' }], 32),
  },
  {
    name: '4 src mixed EN/DE, skew + engine clock bias, bleed .4',
    seed: 4,
    bleed: 0.4,
    sources: [
      src('host', 'h'),
      src('g1', 'a', { skew: 400, textBias: 250 }),
      src('g2', 'b', { skew: 120, textBias: -200, engine: 'chunk', joinAt: 20_000 }),
      src('g3', 'c', { skew: 250, joinAt: 40_000 }),
    ],
    utts: talk(14, [{ id: 'h', lang: 'en' }, { id: 'a', lang: 'de' }, { id: 'b', lang: 'en' }, { id: 'c', lang: 'de' }], 40),
  },
  {
    name: '3 src with true overlapping speech, bleed .2',
    seed: 5,
    bleed: 0.2,
    sources: [src('host', 'h'), src('g1', 'a', { skew: 100 }), src('g2', 'b', { skew: 200 })],
    utts: talk(15, [{ id: 'h', lang: 'en' }, { id: 'a', lang: 'en' }, { id: 'b', lang: 'en' }], 30, 0.45),
  },
  {
    name: '2 src, quiet guest speaker, bleed .45 (host much louder)',
    seed: 6,
    bleed: 0.45,
    sources: [src('host', 'h'), src('g1', 'a', { skew: 200 })],
    utts: talk(16, [{ id: 'h', lang: 'de' }, { id: 'a', lang: 'de' }], 26, 0.15, 'a'),
  },
];


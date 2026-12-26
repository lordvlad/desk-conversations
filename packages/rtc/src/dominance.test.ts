import { describe, expect, test } from 'bun:test';
import { CrossTalkGate, DominanceTracker, type GateEvent } from './dominance';

/** Deterministic clock + timer queue so held segments can be driven without real waiting. */
class Sim {
  now = 1_000_000;
  private timers: { at: number; run: () => void }[] = [];
  private script: { at: number; run: () => void }[] = [];
  sleep = (ms: number) => new Promise<void>((r) => this.timers.push({ at: this.now + ms, run: r }));
  at(t: number, run: () => void) {
    this.script.push({ at: t, run });
  }
  async run(until: number) {
    for (;;) {
      const all = [...this.timers, ...this.script].filter((x) => x.at <= until).sort((a, b) => a.at - b.at);
      const next = all[0];
      if (!next) break;
      this.now = Math.max(this.now, next.at);
      this.timers = this.timers.filter((x) => x !== next);
      this.script = this.script.filter((x) => x !== next);
      next.run();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    this.now = until;
  }
}

describe('DominanceTracker', () => {
  test('the loudest voiced source owns each aligned 100 ms bin; silence is owned by nobody', () => {
    const t = new DominanceTracker();
    for (let ms = 0; ms < 1000; ms += 20) {
      t.push('host', ms, true, 0.2);
      t.push('guest', ms, true, 0.05);
    }
    expect(t.ownerOfBin(3)).toBe('host');
    expect(t.ownerOfBin(50)).toBeUndefined();
    expect(t.isDominant('host', 0, 999)).toBe(true);
    expect(t.isDominant('guest', 0, 999)).toBe(false);
  });

  test('non-speech frames are gated out even when loud (noise cannot win a bin)', () => {
    const t = new DominanceTracker();
    for (let ms = 0; ms < 500; ms += 20) {
      t.push('a', ms, false, 0.9);
      t.push('b', ms, true, 0.03);
    }
    expect(t.ownerOfBin(2)).toBe('b');
  });

  test('ownership flips with the turn; a window is judged by the majority of its voiced bins', () => {
    const t = new DominanceTracker();
    for (let ms = 0; ms < 3000; ms += 20) {
      const aSpeaks = ms < 2000;
      t.push('a', ms, aSpeaks, 0.2);
      t.push('b', ms, !aSpeaks, 0.2);
      t.push('a', ms, !aSpeaks, 0.03); // bleed of the other speaker
      t.push('b', ms, aSpeaks, 0.03);
    }
    expect(t.isDominant('a', 0, 1800)).toBe(true);
    expect(t.isDominant('b', 0, 1800)).toBe(false);
    expect(t.isDominant('b', 2100, 2900)).toBe(true);
    expect(t.isDominant('a', 500, 2500)).toBe(true); // 1500 of 2000 ms
  });

  test('unknown windows count as dominant (never drop on missing evidence); an exact tie has one owner', () => {
    const t = new DominanceTracker();
    expect(t.isDominant('x', 0, 1000)).toBe(true);
    for (let ms = 0; ms < 500; ms += 20) {
      t.push('a', ms, true, 0.1);
      t.push('b', ms, true, 0.1);
    }
    // equal levels: exactly one of them owns the turn, never both (so a duplicate is always dropped on one side)
    expect([t.isDominant('a', 0, 499), t.isDominant('b', 0, 499)].filter(Boolean)).toHaveLength(1);
  });
});

const ev = (sourceId: string, segId: string, text: string, t: number, final = true): GateEvent => ({
  sourceId,
  segId,
  text,
  final,
  t0: t - 2000,
  t1: t,
});

describe('CrossTalkGate', () => {
  function setup() {
    const sim = new Sim();
    const tracker = new DominanceTracker();
    const gate = new CrossTalkGate({ tracker, now: () => sim.now, sleep: sim.sleep });
    return { sim, tracker, gate };
  }
  const speak = (tracker: DominanceTracker, id: string, from: number, to: number, rms: number) => {
    for (let ms = from; ms < to; ms += 20) tracker.push(id, ms, true, rms);
  };

  test('the dominant source passes immediately, even with identical text elsewhere', async () => {
    const { sim, tracker, gate } = setup();
    speak(tracker, 'host', sim.now - 2000, sim.now, 0.2);
    speak(tracker, 'guest', sim.now - 2000, sim.now, 0.04);
    expect(await gate.admit(ev('host', 'h1', 'please open the window', sim.now))).toBe(true);
  });

  test('a quieter source repeating the dominant text is dropped; later updates of the segment stay dropped', async () => {
    const { sim, tracker, gate } = setup();
    speak(tracker, 'host', sim.now - 2000, sim.now, 0.2);
    speak(tracker, 'guest', sim.now - 2000, sim.now, 0.04);
    await gate.admit(ev('host', 'h1', 'please open the window it is hot', sim.now));
    const verdict = gate.admit(ev('guest', 'g1', 'please open the window its hot', sim.now, false));
    await sim.run(sim.now + 50);
    expect(await verdict).toBe(false);
    expect(await gate.admit(ev('guest', 'g1', 'completely different words now', sim.now))).toBe(false);
  });

  test('a non-dominant source with NO matching text is let through after the hold (someone else really spoke)', async () => {
    const { sim, tracker, gate } = setup();
    speak(tracker, 'host', sim.now - 2000, sim.now, 0.2);
    speak(tracker, 'guest', sim.now - 2000, sim.now, 0.04);
    const start = sim.now;
    const verdict = gate.admit(ev('guest', 'g2', 'the train leaves at nine', sim.now));
    await sim.run(start + 2000);
    expect(await verdict).toBe(true);
    expect(gate.stats.held).toBe(1);
  });

  test('holds a fast quiet source until the dominant engine delivers its text, then drops', async () => {
    const { sim, tracker, gate } = setup();
    speak(tracker, 'host', sim.now - 2000, sim.now, 0.2);
    speak(tracker, 'guest', sim.now - 2000, sim.now, 0.04);
    const t = sim.now;
    const guest = gate.admit(ev('guest', 'g3', 'we could meet on thursday morning', t));
    let host: Promise<boolean> | undefined;
    sim.at(t + 700, () => (host = gate.admit(ev('host', 'h3', 'we could meet on thursday morning', t + 700))));
    await sim.run(t + 2000);
    expect(await guest).toBe(false);
    expect(await host).toBe(true);
  });

  test('similar text far apart in time is not a duplicate (±1.5 s window)', async () => {
    const { sim, tracker, gate } = setup();
    const t = sim.now;
    speak(tracker, 'host', t - 2000, t, 0.2);
    await gate.admit(ev('host', 'h4', 'okay sounds good', t));
    sim.now = t + 30_000;
    speak(tracker, 'host', sim.now - 2000, sim.now, 0.2);
    speak(tracker, 'guest', sim.now - 2000, sim.now, 0.04);
    const v = gate.admit(ev('guest', 'g4', 'okay sounds good', sim.now));
    await sim.run(sim.now + 2000);
    expect(await v).toBe(true);
  });

  test('no VAD information at all passes everything (energy VAD absent)', async () => {
    const { sim, gate } = setup();
    expect(await gate.admit(ev('guest', 'g5', 'hello there', sim.now))).toBe(true);
  });

  /**
   * Exit-criterion style simulation: a host mic and 4 guest phones, 80 utterances. Every phone also hears the other
   * speakers (quieter) and transcribes them with small wording differences and its own delay.
   */
  test('with 5 sources and acoustic bleed, <5% of admitted segments are duplicates and no real utterance is lost', async () => {
    const { sim, tracker, gate } = setup();
    const sources = ['host', 'g1', 'g2', 'g3', 'g4'];
    const sentences = Array.from({ length: 80 }, (_, i) => `utterance number ${i} talks about topic ${(i * 7) % 13} with several distinct words ${i * 31}`);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const admitted: { seg: string; real: boolean }[] = [];
    const t0 = sim.now;
    sentences.forEach((text, i) => {
      const start = t0 + i * 5000;
      const speaker = sources[Math.floor(rnd() * sources.length)]!;
      // audio: 2.5 s of speech; the speaker's own mic is loud, everyone else hears it quietly
      // frames arrive in real time (the tracker prunes relative to the newest frame)
      for (const s of sources) {
        const rms = s === speaker ? 0.15 + rnd() * 0.1 : 0.02 + rnd() * 0.04;
        for (let off = 0; off < 2500; off += 500) sim.at(start + off + 500, () => speak(tracker, s, start + off, start + off + 500, rms));
      }
      for (const s of sources) {
        if (s !== speaker && rnd() < 0.3) continue; // some phones don't pick the bleed up at all
        const words = text.split(' ');
        const heard = s === speaker || rnd() < 0.5 ? words : words.filter((_, k) => k !== 3 + Math.floor(rnd() * 5));
        const delay = 2600 + Math.floor(rnd() * 900);
        const segId = `${s}:${i}`;
        sim.at(start + delay, () => {
          void gate.admit({ sourceId: s, segId, text: heard.join(' '), final: true, t0: start, t1: start + 2500 }).then((ok) => {
            if (ok) admitted.push({ seg: segId, real: s === speaker });
          });
        });
      }
    });
    await sim.run(t0 + 80 * 5000 + 5000);
    const real = admitted.filter((a) => a.real).length;
    const dups = admitted.length - real;
    expect(real).toBe(80);
    expect(dups / admitted.length).toBeLessThan(0.05);
  });
});

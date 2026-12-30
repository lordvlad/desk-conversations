import { describe, expect, test } from 'bun:test';
import type { AudioSourceHandle, PcmConsumer } from '@dc/audio';
import { gateSource } from './bleedGate';
import { DedupFilter, type DedupDecision } from './dedup';
import { EnvelopeBank } from './envelope';

/** Deterministic voiced-pattern shared by every microphone that hears the same utterance. */
const shape = (i: number, salt = 0): number => {
  const h = Math.imul((i + 1) * 0x9e3779b1 + salt * 0x85ebca6b, 0xc2b2ae35) >>> 16;
  return h % 100 < 15 ? 0 : 0.4 + ((h >>> 3) % 60) / 100;
};

function speak(bank: EnvelopeBank, src: string, fromMs: number, toMs: number, gain: number, salt = 0, lagMs = 0): void {
  for (let t = fromMs; t < toMs; t += 50) bank.push(src, t + lagMs, 0.15 * gain * shape(Math.round((t - fromMs) / 50), salt));
}

describe('EnvelopeBank', () => {
  test('finds the same utterance on two microphones, with the skew between them, and tells it from a different one', () => {
    const bank = new EnvelopeBank();
    speak(bank, 'host', 1000, 4000, 1);
    speak(bank, 'guest', 1000, 4000, 0.25, 0, 300);
    const same = bank.compare('guest', 'host', 1000, 4600);
    expect(same.corr).toBeGreaterThan(0.8);
    expect(Math.abs(same.lagMs + 300)).toBeLessThanOrEqual(50);
    expect(same.shareB).toBeGreaterThan(0.8);
    const other = new EnvelopeBank();
    speak(other, 'host', 1000, 4000, 1, 0);
    speak(other, 'guest', 1000, 4000, 1, 3);
    expect(other.compare('guest', 'host', 1000, 4000).corr).toBeLessThan(0.5);
  });
});

function filterWith(strength: 'off' | 'normal' | 'strict' = 'normal') {
  const bank = new EnvelopeBank();
  let now = 0;
  const retracted: string[] = [];
  const decisions: DedupDecision[] = [];
  const f = new DedupFilter({
    bank,
    strength,
    now: () => now,
    priority: (id) => (id === 'host' ? 1 : 2),
    onRetract: (ids) => retracted.push(...ids),
    onDecision: (d) => decisions.push(d),
  });
  return { bank, f, retracted, decisions, at: (t: number) => void (now = t) };
}

describe('DedupFilter', () => {
  test('a guest phone that only heard the host is dropped, even with wording differences and a split segment', async () => {
    const { bank, f, at } = filterWith();
    speak(bank, 'host', 1000, 4000, 1);
    speak(bank, 'guest', 1000, 4000, 0.3, 0, 200);
    at(4500);
    expect(await f.admit({ sourceId: 'host', segId: 'h1', text: 'We should move the meeting to Thursday afternoon.', final: true, t0: 1000, t1: 4000 })).toBe(true);
    at(5200);
    expect(await f.admit({ sourceId: 'guest', segId: 'g1', text: 'we should moves the', final: true, t0: 1200, t1: 2600 })).toBe(false);
    expect(await f.admit({ sourceId: 'guest', segId: 'g2', text: 'meeting to Thursday afternoon', final: true, t0: 2600, t1: 4200 })).toBe(false);
  });

  test('the owning microphone wins even when the louder copy arrives later: the shown bleed copy is retracted', async () => {
    const { bank, f, retracted, decisions, at } = filterWith();
    speak(bank, 'host', 1000, 4000, 0.3, 0, 100); // host hears the guest quietly
    speak(bank, 'guest', 1000, 4000, 1);
    at(3000);
    // the host's engine is faster and its diarisation would label the text as somebody else
    const early = f.admit({ sourceId: 'host', segId: 'h1', text: 'Could you pass me the salt', final: false, t0: 1000, t1: 3000 });
    at(5600);
    f.tick();
    expect(await early).toBe(true); // nobody contradicted it within the wait
    at(5700);
    expect(await f.admit({ sourceId: 'guest', segId: 'g1', text: 'Could you pass me the salt please', final: true, t0: 1000, t1: 4000 })).toBe(true);
    expect(retracted).toEqual(['h1']);
    expect(decisions[0]).toMatchObject({ kind: 'retracted', sourceId: 'host', ownerSourceId: 'guest' });
  });

  test('true overlapping speech with different words is kept on both microphones', async () => {
    const { bank, f, at } = filterWith();
    speak(bank, 'host', 1000, 4000, 1, 0);
    speak(bank, 'guest', 1200, 4200, 0.9, 3);
    at(5000);
    expect(await f.admit({ sourceId: 'host', segId: 'h1', text: 'The quarterly numbers look better than we expected', final: true, t0: 1000, t1: 4000 })).toBe(true);
    expect(await f.admit({ sourceId: 'guest', segId: 'g1', text: 'Did anybody send the invoice to the customer', final: true, t0: 1200, t1: 4200 })).toBe(true);
  });

  test('a short interjection is only dropped with acoustic support', async () => {
    const { bank, f, at } = filterWith();
    speak(bank, 'host', 1000, 3000, 1, 0);
    speak(bank, 'guest', 1000, 3000, 0.9, 4); // independent envelope
    at(3500);
    expect(await f.admit({ sourceId: 'host', segId: 'h1', text: 'Okay, yes I agree with that', final: true, t0: 1000, t1: 3000 })).toBe(true);
    expect(await f.admit({ sourceId: 'guest', segId: 'g1', text: 'yes', final: true, t0: 2000, t1: 2400 })).toBe(true);
  });

  test('strength off passes everything; the debug log records why something was removed', async () => {
    const off = filterWith('off');
    speak(off.bank, 'host', 1000, 4000, 1);
    speak(off.bank, 'guest', 1000, 4000, 0.3);
    await off.f.admit({ sourceId: 'host', segId: 'h', text: 'We should move the meeting to Thursday', final: true, t0: 1000, t1: 4000 });
    expect(await off.f.admit({ sourceId: 'guest', segId: 'g', text: 'We should move the meeting to Thursday', final: true, t0: 1000, t1: 4000 })).toBe(true);
    const on = filterWith('normal');
    speak(on.bank, 'host', 1000, 4000, 1);
    speak(on.bank, 'guest', 1000, 4000, 0.3);
    await on.f.admit({ sourceId: 'host', segId: 'h', text: 'We should move the meeting to Thursday', final: true, t0: 1000, t1: 4000 });
    on.at(5000);
    expect(await on.f.admit({ sourceId: 'guest', segId: 'g', text: 'We should move the meeting to Thursday', final: true, t0: 1000, t1: 4000 })).toBe(false);
    expect(on.decisions).toHaveLength(1);
    expect(on.decisions[0]).toMatchObject({ kind: 'dropped', sourceId: 'guest', ownerSourceId: 'host' });
    expect(on.decisions[0]!.cover).toBeGreaterThan(0.9);
  });

  test('a held interim is released by tick when nobody explains it', async () => {
    const { bank, f, at } = filterWith();
    speak(bank, 'host', 1000, 4000, 1);
    speak(bank, 'guest', 1000, 4000, 0.3);
    at(2200);
    const held = f.admit({ sourceId: 'guest', segId: 'g1', text: 'something else entirely here', final: false, t0: 1000, t1: 2000 });
    let settled: boolean | undefined;
    void held.then((v) => (settled = v));
    await Promise.resolve();
    expect(settled).toBeUndefined();
    at(12_000);
    f.tick();
    await held;
    expect(settled).toBe(true);
  });
});

describe('gateSource', () => {
  function rig(speech: (bank: EnvelopeBank) => void, strength: 'normal' | 'strict' = 'normal') {
    const bank = new EnvelopeBank();
    speech(bank);
    let consumer: PcmConsumer | undefined;
    const raw = {
      id: 'guest',
      subscribe: (c: PcmConsumer) => ((consumer = c), () => undefined),
    } as unknown as AudioSourceHandle;
    const live = new Float32Array(320).fill(0.1);
    const heard: boolean[] = [];
    const gate = gateSource(raw, { bank: () => bank, strength: () => strength, originMs: 0 });
    gate.handle.subscribe((frame) => heard.push(frame === live));
    for (let ms = 0; ms < 4000; ms += 20) consumer!(live, ms * 16);
    return { heard, gate };
  }

  test('feeds silence while the phone only hears a louder, correlated voice', () => {
    const { heard, gate } = rig((bank) => {
      speak(bank, 'host', 500, 4000, 1);
      speak(bank, 'guest', 500, 4000, 0.2);
    });
    const open = heard.filter(Boolean).length;
    expect(open).toBeLessThan(heard.length * 0.5);
    expect(gate.mutedMs()).toBeGreaterThan(1500);
  });

  test('keeps the engine fed during genuinely overlapping speech', () => {
    const { heard } = rig((bank) => {
      speak(bank, 'host', 500, 4000, 1, 0);
      speak(bank, 'guest', 500, 4000, 0.8, 3); // its own speaker, independent envelope
    });
    expect(heard.filter((x) => !x).length).toBeLessThan(heard.length * 0.1);
  });

  test('is transparent when the filter is off', () => {
    const bank = new EnvelopeBank();
    speak(bank, 'host', 500, 4000, 1);
    speak(bank, 'guest', 500, 4000, 0.2);
    let consumer: PcmConsumer | undefined;
    const raw = { id: 'guest', subscribe: (c: PcmConsumer) => ((consumer = c), () => undefined) } as unknown as AudioSourceHandle;
    const live = new Float32Array(320).fill(0.1);
    let silent = 0;
    gateSource(raw, { bank: () => bank, strength: () => 'off', originMs: 0 }).handle.subscribe((f) => void (f !== live && silent++));
    for (let ms = 0; ms < 4000; ms += 20) consumer!(live, ms * 16);
    expect(silent).toBe(0);
  });
});

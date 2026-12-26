import { describe, expect, test } from 'bun:test';
import { dbFromLinear, isSpeechActive, LevelMeter, NoiseFloorEstimator } from './levels';

describe('dbFromLinear', () => {
  test('converts amplitude to dBFS with a −100 floor', () => {
    expect(dbFromLinear(1)).toBeCloseTo(0, 6);
    expect(dbFromLinear(0.5)).toBeCloseTo(-6.0206, 3);
    expect(dbFromLinear(0.001)).toBeCloseTo(-60, 3);
    expect(dbFromLinear(0)).toBe(-100);
    expect(dbFromLinear(1e-9)).toBe(-100);
  });
});

describe('LevelMeter', () => {
  test('attacks almost instantly', () => {
    const m = new LevelMeter();
    m.push(0.001, 0.001);
    const r = m.push(0.5, 0.6);
    expect(r.rms).toBeGreaterThan(0.5 * 0.8);
    expect(r.rms).toBeLessThanOrEqual(0.5);
  });

  test('rms releases with a ~300 ms time constant', () => {
    const m = new LevelMeter();
    for (let i = 0; i < 10; i++) m.push(0.5, 0.5);
    const loud = m.reading.rms;
    let r = loud;
    for (let i = 0; i < 15; i++) r = m.push(0, 0).rms; // 300 ms of silence
    expect(r / loud).toBeCloseTo(Math.exp(-1), 1);
    for (let i = 0; i < 400; i++) r = m.push(0, 0).rms;
    expect(r).toBeLessThan(1e-4);
  });

  test('peak is held for ~1 s, then released', () => {
    const m = new LevelMeter();
    m.push(0.1, 0.8);
    let r = m.reading;
    for (let i = 0; i < 45; i++) r = m.push(0.01, 0.02); // 900 ms
    expect(r.peak).toBe(0.8);
    for (let i = 0; i < 40; i++) r = m.push(0.01, 0.02); // up to 1.7 s
    expect(r.peak).toBeLessThan(0.8);
    expect(r.peak).toBeGreaterThanOrEqual(0.02);
    for (let i = 0; i < 400; i++) r = m.push(0.01, 0.02);
    expect(r.peak).toBeCloseTo(0.02, 3);
  });

  test('db tracks the smoothed rms', () => {
    const m = new LevelMeter();
    let r = m.reading;
    for (let i = 0; i < 50; i++) r = m.push(0.1, 0.1);
    expect(r.db).toBeCloseTo(-20, 0);
  });

  test('noise floor sits at the ambient level and speech stands 9 dB above it', () => {
    const m = new LevelMeter();
    for (let i = 0; i < 250; i++) m.push(0.002, 0.004); // 5 s ambient
    expect(m.noiseFloorDb).toBeCloseTo(dbFromLinear(0.002), 0);
    expect(m.speechActive).toBe(false);
    for (let i = 0; i < 25; i++) m.push(0.05, 0.2); // 0.5 s speech
    expect(m.speechActive).toBe(true);
    expect(m.noiseFloorDb).toBeCloseTo(dbFromLinear(0.002), 0); // the min ignores the burst
    for (let i = 0; i < 100; i++) m.push(0.002, 0.004);
    expect(m.speechActive).toBe(false);
  });

  test('noise floor follows a rising ambient level once the 10 s window has passed', () => {
    const m = new LevelMeter();
    for (let i = 0; i < 100; i++) m.push(0.001, 0.002);
    for (let i = 0; i < 700; i++) m.push(0.02, 0.04); // 14 s louder room
    expect(m.noiseFloor).toBeGreaterThan(0.015);
    expect(m.speechActive).toBe(false);
  });

  test('a faint voice just above the floor is not speech; digital silence never reads as speech hiss', () => {
    const m = new LevelMeter();
    for (let i = 0; i < 100; i++) m.push(0, 0);
    expect(m.noiseFloorDb).toBe(-80);
    expect(m.speechActive).toBe(false);
    expect(isSpeechActive(dbToLin(-72), dbToLin(-80))).toBe(false);
    expect(isSpeechActive(dbToLin(-70), dbToLin(-80))).toBe(true);
  });
});

describe('NoiseFloorEstimator', () => {
  test('is the minimum over the sliding window', () => {
    const e = new NoiseFloorEstimator(1000);
    e.push(0, 0.01);
    e.push(300, 0.003);
    e.push(600, 0.02);
    expect(e.linear).toBe(0.003);
    e.push(1250, 0.02); // t=300 is now older than the window? 1250-1000=250 → evicts t=0 only
    expect(e.linear).toBe(0.003);
    e.push(1400, 0.02); // evicts t=300
    expect(e.linear).toBe(0.02);
  });

  test('stays correct over a long run (queue compaction)', () => {
    const e = new NoiseFloorEstimator(10_000);
    for (let i = 0; i < 20_000; i++) e.push(i * 20, 0.01 + 0.001 * Math.sin(i / 50));
    const t = 19_999 * 20;
    let min = Infinity;
    for (let i = 0; i < 20_000; i++) if (i * 20 >= t - 10_000) min = Math.min(min, 0.01 + 0.001 * Math.sin(i / 50));
    expect(e.linear).toBeCloseTo(min, 9);
  });
});

function dbToLin(db: number): number {
  return 10 ** (db / 20);
}

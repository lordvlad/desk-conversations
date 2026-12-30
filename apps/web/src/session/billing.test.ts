import { describe, expect, test } from 'bun:test';
import { settingsStore } from '@dc/store';
import { BillingMeter, addToLedger, effectiveRate, getLedger, monthKey, monthTotal, setRateOverride } from './billing';

function setup() {
  let t = 1_000_000;
  const meter = new BillingMeter(() => t);
  return { meter, advance: (s: number) => (t += s * 1000) };
}

describe('BillingMeter', () => {
  test('every parallel source (guests) is billed on its own', () => {
    const { meter, advance } = setup();
    meter.start('mic', 0.006);
    advance(30);
    meter.start('guest-1', 0.006);
    meter.start('guest-2', 0.006);
    advance(60);
    const s = meter.snapshot();
    expect(s.seconds).toBe(90 + 60 + 60);
    expect(s.costUsd).toBeCloseTo((210 / 60) * 0.006, 9);
    expect(s.running).toBe(3);
  });

  test('pause and reconnect gaps are not billed', () => {
    const { meter, advance } = setup();
    meter.start('mic', 0.01);
    advance(60);
    meter.stop('mic'); // paused
    advance(600);
    meter.start('mic', 0.01); // resumed
    advance(30);
    meter.stop('mic'); // connection lost
    advance(5);
    meter.start('mic', 0.01); // reconnected
    advance(30);
    meter.stop('mic');
    const s = meter.snapshot();
    expect(s.seconds).toBe(120);
    expect(s.costUsd).toBeCloseTo(0.02, 9);
  });

  test('starting a running source again does not reset or double-count it', () => {
    const { meter, advance } = setup();
    meter.start('mic', 0.01);
    advance(30);
    meter.start('mic', 0.01);
    advance(30);
    expect(meter.snapshot().seconds).toBe(60);
    expect(meter.snapshot().running).toBe(1);
  });

  test('a model change prices each interval at its own rate', () => {
    const { meter, advance } = setup();
    meter.start('mic', 0.006);
    advance(60);
    meter.stop('mic');
    meter.start('mic', 0.017); // reopened with another model
    advance(60);
    meter.start('mic', 0.003); // switched while running: the interval is split
    advance(60);
    const s = meter.snapshot();
    expect(s.seconds).toBe(180);
    expect(s.costUsd).toBeCloseTo(0.006 + 0.017 + 0.003, 9);
  });

  test('intervals without a known rate are reported as unpriced, not as free', () => {
    const { meter, advance } = setup();
    meter.start('mic', undefined);
    advance(60);
    meter.start('guest', 0.01);
    advance(60);
    meter.stopAll();
    const s = meter.snapshot();
    expect(s.seconds).toBe(180);
    expect(s.unpricedSeconds).toBe(120);
    expect(s.costUsd).toBeCloseTo(0.01, 9);
  });

  test('stopAll closes every source and the snapshot stops growing', () => {
    const { meter, advance } = setup();
    meter.start('a', 0.01);
    meter.start('b', 0.01);
    advance(10);
    meter.stopAll();
    advance(100);
    expect(meter.snapshot()).toMatchObject({ seconds: 20, running: 0 });
  });
});

describe('ledger helpers', () => {
  test('monthKey uses the local calendar month, monthTotal sums engines', () => {
    expect(monthKey(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026-12');
    expect(monthKey(new Date(2027, 0, 1, 0, 1).getTime())).toBe('2027-01');
    const total = monthTotal(
      { '2026-12': { deepgram: { seconds: 60, costUsd: 0.01, unpricedSeconds: 0 }, gladia: { seconds: 30, costUsd: 0, unpricedSeconds: 30 } } },
      '2026-12',
    );
    expect(total).toEqual({ seconds: 90, costUsd: 0.01, unpricedSeconds: 30 });
  });
});

describe('rates and ledger (settings-backed)', () => {
  test('a user rate wins over the list price; unknown prices stay unknown until a rate is set', () => {
    settingsStore.getState().reset();
    expect(effectiveRate('deepgram', { diarize: false, model: 'nova-2' }).override).toBe(false);
    expect(effectiveRate('gladia').perMinuteUsd).toBeUndefined();
    setRateOverride('gladia', 0.006);
    setRateOverride('deepgram', 0.01);
    expect(effectiveRate('gladia')).toMatchObject({ perMinuteUsd: 0.006, override: true });
    expect(effectiveRate('deepgram', {}).perMinuteUsd).toBe(0.01);
    expect(effectiveRate('deepgram', {}).quote?.sourceUrl).toContain('deepgram.com');
    setRateOverride('deepgram', undefined);
    expect(effectiveRate('deepgram', {}).override).toBe(false);
    expect(effectiveRate('webspeech').perMinuteUsd).toBeUndefined();
  });

  test('the ledger accumulates per month and engine', () => {
    settingsStore.getState().reset();
    const dec = new Date(2026, 11, 15).getTime();
    addToLedger('deepgram', dec, { seconds: 60, costUsd: 0.01, unpricedSeconds: 0 });
    addToLedger('deepgram', dec, { seconds: 120, costUsd: 0.02, unpricedSeconds: 0 });
    addToLedger('gladia', dec, { seconds: 30, costUsd: 0, unpricedSeconds: 30 });
    addToLedger('deepgram', new Date(2027, 0, 2).getTime(), { seconds: 5, costUsd: 0.001, unpricedSeconds: 0 });
    const l = getLedger();
    expect(monthTotal(l, '2026-12')).toEqual({ seconds: 210, costUsd: 0.03, unpricedSeconds: 30 });
    expect(l['2027-01']!.deepgram!.seconds).toBe(5);
  });
});

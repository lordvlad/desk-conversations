import { describe, expect, test } from 'bun:test';
import { CLASS, defaultSoundSettings, type SoundSettings } from './categories';
import { SoundEventTracker, type SoundWindow } from './tracker';

const HOP = 488;
const win = (endMs: number, entries: Record<number, number>, sourceId = 'mic', rms = 0.1): SoundWindow => {
  const scores = new Float32Array(521);
  for (const [i, v] of Object.entries(entries)) scores[Number(i)] = v;
  return { sourceId, endMs, durationMs: 975, scores, rms };
};
const make = (patch: (s: SoundSettings) => void = () => {}) => {
  const settings = defaultSoundSettings();
  patch(settings);
  return { settings, tracker: new SoundEventTracker(() => settings) };
};
const bell = (v: number) => ({ [CLASS.doorbell]: v });

describe('SoundEventTracker', () => {
  test('a detection above the threshold starts one event; sustained detections extend it', () => {
    const { tracker } = make();
    const first = tracker.push(win(1000, bell(0.8)));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ type: 'start', category: 'doorbell', sub: 'bell', sourceId: 'mic', urgent: false });
    expect(first[0]?.t0).toBe(25); // window start = end − 975
    for (let t = 1000 + HOP; t < 6000; t += HOP) expect(tracker.push(win(t, bell(0.8)))).toEqual([]);
  });

  test('below the threshold nothing starts; just above does', () => {
    const { tracker } = make();
    expect(tracker.push(win(1000, bell(0.33)))).toEqual([]);
    expect(tracker.push(win(1500, bell(0.36)))).toHaveLength(1);
  });

  test('hold time: the event ends only after holdMs without detections, then a new one may start', () => {
    const { tracker, settings } = make();
    const hold = settings.doorbell.holdMs;
    tracker.push(win(1000, bell(0.9)));
    // quiet windows inside the hold time keep the event open and spawn no second one
    for (let t = 1000 + HOP; t < 1000 + hold; t += HOP) expect(tracker.push(win(t, bell(0.0)))).toEqual([]);
    const ended = tracker.push(win(1000 + hold, bell(0.0)));
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ type: 'end', category: 'doorbell', confidence: expect.closeTo(0.9, 5), t1: 1000 });
    const again = tracker.push(win(1000 + hold + 500, bell(0.9)));
    expect(again.map((u) => u.type)).toEqual(['start']);
    expect(again[0]?.eventId).not.toBe(ended[0]?.eventId);
  });

  test('a detection during the hold time extends the event instead of creating a new chip', () => {
    const { tracker, settings } = make();
    tracker.push(win(1000, bell(0.9)));
    expect(tracker.push(win(4000, bell(0.9)))).toEqual([]);
    // the hold counts from the LAST detection
    expect(tracker.push(win(4000 + settings.doorbell.holdMs - 1, bell(0)))).toEqual([]);
    expect(tracker.push(win(4000 + settings.doorbell.holdMs, bell(0)))).toHaveLength(1);
  });

  test('hysteresis: scores between 70 % and 100 % of the threshold keep an event alive but cannot start one', () => {
    const { tracker, settings } = make();
    const thr = settings.doorbell.threshold;
    expect(tracker.push(win(1000, bell(thr * 0.8)))).toEqual([]);
    tracker.push(win(1500, bell(thr)));
    tracker.push(win(1500 + settings.doorbell.holdMs - 1, bell(thr * 0.8))); // renews the hold
    expect(tracker.push(win(1500 + settings.doorbell.holdMs + 1000, bell(0)))).toEqual([]);
  });

  test('confirmWindows: a single noisy window does not start a baby-cry event', () => {
    const { tracker } = make();
    const cry = (v: number) => ({ [CLASS.babyCry]: v });
    expect(tracker.push(win(1000, cry(0.9)))).toEqual([]);
    expect(tracker.push(win(1500, cry(0.0)))).toEqual([]); // streak broken
    expect(tracker.push(win(2000, cry(0.9)))).toEqual([]);
    const s = tracker.push(win(2500, cry(0.9)));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: 'start', category: 'baby' });
    expect(s[0]?.t0).toBe(1025); // starts where the confirming streak began
  });

  test('urgent categories are flagged; sub-label follows the strongest class', () => {
    const { tracker } = make();
    const s = tracker.push(win(1000, { [CLASS.smokeDetector]: 0.9, [CLASS.alarm]: 0.5 }));
    expect(s[0]).toMatchObject({ category: 'alarm', sub: 'smoke', urgent: true });
    expect(s[0]?.confidence).toBeCloseTo(0.9, 5);
  });

  test('per-category settings: disabled categories never fire, thresholds and hold times are honoured', () => {
    const off = make((s) => (s.dog.enabled = false));
    expect(off.tracker.push(win(1000, { [CLASS.bark]: 0.99 }))).toEqual([]);
    const strict = make((s) => (s.dog.threshold = 0.95));
    expect(strict.tracker.push(win(1000, { [CLASS.bark]: 0.9 }))).toEqual([]);
    expect(strict.tracker.push(win(1500, { [CLASS.bark]: 0.96 }))).toHaveLength(1);
    const short = make((s) => (s.dog.holdMs = 1000));
    short.tracker.push(win(1000, { [CLASS.bark]: 0.9 }));
    expect(short.tracker.push(win(2000, {}))).toHaveLength(1);
  });

  test('disabling a category ends its running event at once', () => {
    const { tracker, settings } = make();
    tracker.push(win(1000, bell(0.9)));
    settings.doorbell.enabled = false;
    const u = tracker.push(win(1500, bell(0.9)));
    expect(u.map((x) => x.type)).toEqual(['end']);
  });

  test('several sources hearing the same doorbell produce one event (first source wins)', () => {
    const { tracker } = make();
    const a = tracker.push(win(1000, bell(0.7), 'mic'));
    const b = tracker.push(win(1100, bell(0.9), 'guest-1'));
    expect(a).toHaveLength(1);
    expect(b).toEqual([]);
    expect(a[0]?.sourceId).toBe('mic');
  });

  test('flush ends held events when no more audio arrives; endAll closes everything', () => {
    const { tracker, settings } = make();
    tracker.push(win(1000, bell(0.9)));
    expect(tracker.flush(1000 + settings.doorbell.holdMs - 1)).toEqual([]);
    expect(tracker.flush(1000 + settings.doorbell.holdMs)).toHaveLength(1);
    tracker.push(win(30000, { [CLASS.bark]: 0.9 }));
    tracker.push(win(30000, bell(0.9)));
    expect(tracker.endAll(31000).map((u) => u.category).sort()).toEqual(['dog', 'doorbell']);
  });

  test('distant speech only counts faint speech', () => {
    const { tracker } = make((s) => {
      s.distantSpeech.enabled = true;
    });
    const faint = { [CLASS.speech]: 0.9 };
    let started = 0;
    for (let i = 1; i <= 4; i++) started += tracker.push(win(i * HOP + 1000, faint, 'mic', 0.003)).length;
    expect(started).toBe(1);
    const loud = make((s) => (s.distantSpeech.enabled = true));
    let loudStarted = 0;
    for (let i = 1; i <= 4; i++) loudStarted += loud.tracker.push(win(i * HOP + 1000, faint, 'mic', 0.1)).length;
    expect(loudStarted).toBe(0);
  });
});

import { describe, expect, test } from 'bun:test';
import { lookupPrice, PRICES_AS_OF } from './pricing';

const perMin = (engine: string, config?: Record<string, unknown>) => lookupPrice(engine, config)?.perMinuteUsd;

describe('lookupPrice', () => {
  test('deepgram: model, multilingual, diarization and keyterm components', () => {
    expect(perMin('deepgram', { diarize: false, model: 'nova-3' })).toBeCloseTo(0.0048 + 0.0013, 6);
    expect(perMin('deepgram', { diarize: false, multilingual: true })).toBeCloseTo(0.0058 + 0.0013, 6);
    expect(perMin('deepgram', {})).toBeCloseTo(0.0048 + 0.002 + 0.0013, 6);
    // Nova-2: $0.35/h, no keyterm prompting
    expect(perMin('deepgram', { model: 'nova-2', diarize: false })).toBeCloseTo(0.35 / 60, 6);
  });
  test('every quote names its vendor page and check date', () => {
    for (const id of ['deepgram', 'openai', 'azure', 'assemblyai', 'speechmatics']) {
      const q = lookupPrice(id, {})!;
      expect(q.sourceUrl).toMatch(/^https:\/\//);
      expect(q.asOf).toBe(PRICES_AS_OF);
    }
  });
  test('openai per model, unknown model falls back to the default model', () => {
    expect(perMin('openai', { model: 'gpt-transcribe' })).toBe(0.0045);
    expect(perMin('openai', { model: 'nonsense' })).toBe(0.017);
  });
  test('azure standard plus diarization add-on per hour', () => {
    expect(perMin('azure', { diarize: false })! * 60).toBeCloseTo(1.0, 6);
    expect(perMin('azure', {})! * 60).toBeCloseTo(1.3, 6);
  });
  test('assemblyai / speechmatics / google by model; unpriced = no estimate', () => {
    expect(perMin('assemblyai', { diarization: false })! * 60).toBeCloseTo(0.3, 6);
    expect(perMin('assemblyai', { model: 'assemblyai-stt-3-7-realtime-agent' })! * 60).toBeCloseTo(0.57, 6);
    expect(lookupPrice('assemblyai', { model: 'universal-3-6-pro' })).toBeUndefined();
    expect(perMin('speechmatics', { model: 'standard' })! * 60).toBeCloseTo(0.3, 6);
    expect(perMin('speechmatics', {})! * 60).toBeCloseTo(0.54, 6);
    expect(perMin('google', { model: 'long' })).toBe(0.016);
    expect(lookupPrice('google', { model: 'chirp_3' })).toBeUndefined();
  });
  test('local, browser and currency-unsupported engines have no price', () => {
    for (const id of ['webspeech', 'whisper-local', 'gladia', 'nope']) expect(lookupPrice(id, {})).toBeUndefined();
  });
});

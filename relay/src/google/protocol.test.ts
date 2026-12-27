import { describe, expect, test } from 'bun:test';
import {
  PHRASE_BOOST,
  buildConfigRequest,
  durationToMs,
  googleAddress,
  isStopMessage,
  mapGrpcError,
  mapResponse,
  parseStartMessage,
  recognizerPath,
  type StartMessage,
} from './protocol';

const validStart = {
  type: 'start',
  accessToken: 'ya29.token-value',
  projectId: 'my-project',
  location: 'us',
  recognizer: '_',
  languageCodes: ['en-US'],
  model: 'chirp_2',
  sampleRateHertz: 16000,
};

function parseOk(o: unknown): StartMessage {
  const r = parseStartMessage(JSON.stringify(o));
  if (!r.ok) throw new Error(r.message);
  return r.start;
}

describe('parseStartMessage', () => {
  test('accepts a full message and applies defaults', () => {
    expect(parseOk(validStart)).toEqual({
      accessToken: 'ya29.token-value',
      projectId: 'my-project',
      location: 'us',
      recognizer: '_',
      languageCodes: ['en-US'],
      model: 'chirp_2',
      sampleRateHertz: 16000,
      interimResults: true,
      phrases: [],
      voiceActivityEvents: false,
    });
    const minimal = parseOk({ ...validStart, recognizer: undefined, sampleRateHertz: undefined });
    expect(minimal.recognizer).toBe('_');
    expect(minimal.sampleRateHertz).toBe(16000);
  });

  test('passes optional fields through, trims and caps phrases', () => {
    const many = Array.from({ length: 1200 }, (_, i) => `phrase ${i}`);
    const s = parseOk({ ...validStart, interimResults: false, voiceActivityEvents: true, phrases: [' Kubernetes ', '', 'x'.repeat(101), ...many] });
    expect(s.interimResults).toBe(false);
    expect(s.voiceActivityEvents).toBe(true);
    expect(s.phrases[0]).toBe('Kubernetes');
    expect(s.phrases).toHaveLength(1000);
    expect(s.phrases.includes('')).toBe(false);
  });

  test.each([
    ['not json', 'nope'],
    ['array', '[]'],
    ['wrong type', JSON.stringify({ ...validStart, type: 'hello' })],
    ['missing token', JSON.stringify({ ...validStart, accessToken: undefined })],
    ['token with whitespace', JSON.stringify({ ...validStart, accessToken: 'a b' })],
    ['project path injection', JSON.stringify({ ...validStart, projectId: 'p/locations/x' })],
    ['host injection via location', JSON.stringify({ ...validStart, location: 'us.evil.example' })],
    ['uppercase location', JSON.stringify({ ...validStart, location: 'US' })],
    ['recognizer path injection', JSON.stringify({ ...validStart, recognizer: 'a/b' })],
    ['empty languageCodes', JSON.stringify({ ...validStart, languageCodes: [] })],
    ['non-string language', JSON.stringify({ ...validStart, languageCodes: [1] })],
    ['missing model', JSON.stringify({ ...validStart, model: undefined })],
    ['sample rate too low', JSON.stringify({ ...validStart, sampleRateHertz: 100 })],
    ['fractional sample rate', JSON.stringify({ ...validStart, sampleRateHertz: 16000.5 })],
    ['phrases not strings', JSON.stringify({ ...validStart, phrases: [1] })],
    ['interimResults not boolean', JSON.stringify({ ...validStart, interimResults: 'yes' })],
  ])('rejects %s', (_name, text) => {
    expect(parseStartMessage(text).ok).toBe(false);
  });

  test('error messages never echo the token', () => {
    const r = parseStartMessage(JSON.stringify({ ...validStart, location: 'BAD LOCATION' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).not.toContain(validStart.accessToken);
  });
});

describe('isStopMessage', () => {
  test('recognizes only {"type":"stop"}', () => {
    expect(isStopMessage('{"type":"stop"}')).toBe(true);
    expect(isStopMessage('{"type":"start"}')).toBe(false);
    expect(isStopMessage('stop')).toBe(false);
    expect(isStopMessage('null')).toBe(false);
  });
});

describe('addresses', () => {
  test('global vs regional host, recognizer resource path', () => {
    expect(googleAddress('global')).toBe('speech.googleapis.com:443');
    expect(googleAddress('us')).toBe('us-speech.googleapis.com:443');
    expect(googleAddress('europe-west4')).toBe('europe-west4-speech.googleapis.com:443');
    expect(recognizerPath({ projectId: 'p1', location: 'eu', recognizer: 'rec' })).toBe('projects/p1/locations/eu/recognizers/rec');
  });
});

describe('buildConfigRequest', () => {
  test('explicit LINEAR16 mono config with punctuation, word offsets and streaming features', () => {
    const req = buildConfigRequest(parseOk(validStart));
    expect(req).toEqual({
      recognizer: 'projects/my-project/locations/us/recognizers/_',
      streamingConfig: {
        config: {
          explicitDecodingConfig: { encoding: 'LINEAR16', sampleRateHertz: 16000, audioChannelCount: 1 },
          languageCodes: ['en-US'],
          model: 'chirp_2',
          features: { enableAutomaticPunctuation: true, enableWordTimeOffsets: true },
        },
        streamingFeatures: { interimResults: true, enableVoiceActivityEvents: false },
      },
    });
  });

  test('phrases become one inline phrase set with boosts', () => {
    const req = buildConfigRequest(parseOk({ ...validStart, phrases: ['Hono', 'gRPC'], interimResults: false, voiceActivityEvents: true }));
    expect(req.streamingConfig.config.adaptation).toEqual({
      phraseSets: [{ inlinePhraseSet: { phrases: [{ value: 'Hono', boost: PHRASE_BOOST }, { value: 'gRPC', boost: PHRASE_BOOST }] } }],
    });
    expect(req.streamingConfig.streamingFeatures).toEqual({ interimResults: false, enableVoiceActivityEvents: true });
  });
});

describe('durationToMs', () => {
  test('handles Long-as-string seconds, nanos, and absent values', () => {
    expect(durationToMs({ seconds: '12', nanos: 340_000_000 })).toBe(12_340);
    expect(durationToMs({ nanos: 500_000_000 })).toBe(500);
    expect(durationToMs({})).toBe(0);
    expect(durationToMs(undefined)).toBeUndefined();
    expect(durationToMs(null)).toBeUndefined();
  });
});

describe('mapResponse', () => {
  test('interim result: text, stability, endMs; no words => no startMs', () => {
    expect(
      mapResponse({
        results: [{ alternatives: [{ transcript: 'hello wor' }], isFinal: false, stability: 0.5, resultEndOffset: { seconds: '1', nanos: 200_000_000 }, languageCode: 'en-us' }],
      }),
    ).toEqual([{ type: 'result', text: 'hello wor', isFinal: false, stability: 0.5, endMs: 1200, languageCode: 'en-us' }]);
  });

  test('final result: startMs from first word, endMs from result_end_offset, speaker label, channel tag', () => {
    expect(
      mapResponse({
        results: [
          {
            alternatives: [
              {
                transcript: 'hello world',
                words: [
                  { word: 'hello', startOffset: { seconds: '2', nanos: 100_000_000 }, endOffset: { seconds: '2', nanos: 600_000_000 }, speakerLabel: '1' },
                  { word: 'world', startOffset: { seconds: '2', nanos: 700_000_000 }, endOffset: { seconds: '3', nanos: 300_000_000 }, speakerLabel: '1' },
                ],
              },
              { transcript: 'ignored alternative' },
            ],
            isFinal: true,
            resultEndOffset: { seconds: '3', nanos: 350_000_000 },
            channelTag: 2,
          },
        ],
      }),
    ).toEqual([{ type: 'result', text: 'hello world', isFinal: true, startMs: 2100, endMs: 3350, speakerLabel: '1', channelTag: 2 }]);
  });

  test('falls back to last word end, skips results without alternatives, keeps order, ignores speech events', () => {
    const out = mapResponse({
      results: [
        { alternatives: [], isFinal: true },
        { alternatives: [{ transcript: 'a', words: [{ startOffset: {}, endOffset: { nanos: 250_000_000 } }] }], isFinal: true },
        { alternatives: [{ transcript: 'b' }] },
      ],
    });
    expect(out.map((m) => m.text)).toEqual(['a', 'b']);
    expect(out[0]).toEqual({ type: 'result', text: 'a', isFinal: true, startMs: 0, endMs: 250 });
    expect(out[1]?.isFinal).toBe(false);
    expect(mapResponse({})).toEqual([]);
  });
});

describe('mapGrpcError', () => {
  test.each([
    [16, 'unauthenticated', true],
    [7, 'permission-denied', true],
    [3, 'invalid-argument', true],
    [5, 'not-found', true],
    [14, 'unavailable', false],
    [10, 'aborted', false],
    [4, 'deadline-exceeded', false],
    [8, 'resource-exhausted', false],
    [2, 'internal', false],
  ])('status %d -> %s (fatal=%s)', (code, expected, fatal) => {
    expect(mapGrpcError({ code, details: 'details' })).toEqual({ type: 'error', message: 'details', code: expected, fatal });
  });

  test('scrubs secrets and bounds the length', () => {
    const e = mapGrpcError({ code: 16, details: `bad token ya29.SECRET in header ya29.SECRET ${'x'.repeat(1000)}` }, ['ya29.SECRET']);
    expect(e.message).not.toContain('ya29.SECRET');
    expect(e.message).toContain('[redacted]');
    expect(e.message.length).toBeLessThanOrEqual(500);
  });

  test('empty details still produce a message', () => {
    expect(mapGrpcError({ code: 14 }).message).toBe('gRPC status 14');
  });
});

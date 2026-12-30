import { describe, expect, test } from 'bun:test';
import { cleanTranscript, TranscriptMerger, trimOverlap } from './merge';

describe('trimOverlap (forced-split overlap dedupe)', () => {
  test('drops the words the previous utterance ended with', () => {
    expect(trimOverlap('we should meet at the old train station', 'train station tomorrow at noon')).toEqual({
      text: 'tomorrow at noon',
      dropped: 2,
    });
  });
  test('ignores case and punctuation, keeps the original text of the rest', () => {
    expect(trimOverlap('Das war, na ja, Bahnhof.', 'bahnhof! Und dann sind wir gegangen.')).toEqual({
      text: 'Und dann sind wir gegangen.',
      dropped: 1,
    });
  });
  test('prefers the longest match', () => {
    expect(trimOverlap('a b c b c', 'b c b c d')).toEqual({ text: 'd', dropped: 4 });
  });
  test('no overlap leaves the text alone', () => {
    expect(trimOverlap('hello there', 'general kenobi')).toEqual({ text: 'general kenobi', dropped: 0 });
  });
  test('a fully duplicated head leaves nothing', () => {
    expect(trimOverlap('good morning everyone', 'morning everyone').text).toBe('');
  });
});

describe('cleanTranscript', () => {
  test('removes annotations and music notes', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscript('hello (laughs) world ♪')).toBe('hello world');
  });
  test('collapses decoder loops but keeps natural repetition', () => {
    expect(cleanTranscript('and the and the and the and the and the end')).toBe('and the end');
    expect(cleanTranscript('no no no really')).toBe('no no no really');
    expect(cleanTranscript('but I had a high-high-high-high-high-high-')).toBe('but I had a high');
  });
  test('drops silence hallucinations only on very short utterances', () => {
    expect(cleanTranscript('Thank you.', { speechMs: 600 })).toBe('');
    expect(cleanTranscript('Thank you.', { speechMs: 3000 })).toBe('Thank you.');
    expect(cleanTranscript('Untertitel der Amara.org-Community', { speechMs: 900 })).toBe('');
  });
  test('drops subtitle credits at any length, keeps sentences that merely mention subtitles', () => {
    expect(cleanTranscript('Untertitel im Auftrag des ZDF für funk, 2017', { speechMs: 8000 })).toBe('');
    expect(cleanTranscript('Subtitles by the Amara.org community')).toBe('');
    expect(cleanTranscript('Sous-titres réalisés par la communauté d’Amara.org')).toBe('');
    expect(cleanTranscript('Ich lese gern Untertitel von alten Filmen')).toBe('Ich lese gern Untertitel von alten Filmen');
    expect(cleanTranscript('The subtitles were late again')).toBe('The subtitles were late again');
  });
});

describe('TranscriptMerger', () => {
  test('interim text is replaced by the final under the same segKey', () => {
    const m = new TranscriptMerger();
    m.begin(1, 100, false);
    const i1 = m.interim(1, 1, 'hello wor', 600);
    const i2 = m.interim(1, 2, 'hello world', 1100);
    const f = m.final(1, { text: 'Hello, world.', t1: 1500, words: [{ text: 'Hello,', t0: 100, t1: 400 }] });
    expect(i1).toMatchObject({ type: 'interim', text: 'hello wor', t0: 100, t1: 600 });
    expect(i2).toMatchObject({ type: 'interim', text: 'hello world' });
    expect(f).toMatchObject({ type: 'final', text: 'Hello, world.', t0: 100, t1: 1500 });
    expect([i1, i2, f].map((e) => (e as { segKey: string }).segKey)).toEqual(['loc1', 'loc1', 'loc1']);
    expect((f as { words?: unknown[] }).words).toHaveLength(1);
  });

  test('stale, repeated and post-final interims are ignored', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    expect(m.interim(1, 2, 'second', 900)).toBeDefined();
    expect(m.interim(1, 1, 'first (late)', 500)).toBeUndefined();
    expect(m.interim(1, 3, 'second', 1400)).toBeUndefined();
    expect(m.interim(1, 4, '', 1900)).toBeUndefined();
    m.final(1, { text: 'Second.', t1: 2000 });
    expect(m.interim(1, 5, 'second again', 2100)).toBeUndefined();
    expect(m.final(1, { text: 'dup', t1: 2200 })).toBeUndefined();
  });

  test('a final that decodes to nothing keeps what the interim showed', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    m.interim(1, 1, 'meet me at noon', 800);
    expect(m.final(1, { text: '[BLANK_AUDIO]', t1: 1000 })).toMatchObject({ type: 'final', text: 'meet me at noon', t1: 1000 });
  });

  test('nothing shown and nothing decoded emits nothing', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    expect(m.final(1, { text: '', t1: 500 })).toBeUndefined();
  });

  test('a continuation drops the words that the previous utterance already showed, in text and words', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    m.final(1, { text: 'and that is why the old train station', t1: 20_000 });
    m.begin(2, 19_600, true);
    const f = m.final(2, {
      text: 'train station was closed',
      t1: 24_000,
      words: [
        { text: 'train', t0: 19_600, t1: 19_800 },
        { text: 'station', t0: 19_800, t1: 20_100 },
        { text: 'was', t0: 20_100, t1: 20_300 },
        { text: 'closed', t0: 20_300, t1: 20_700 },
      ],
    }) as { text: string; words: { text: string }[] };
    expect(f.text).toBe('was closed');
    expect(f.words.map((w) => w.text)).toEqual(['was', 'closed']);
  });

  test('discard of a shown interim finalises it, of an empty one forgets it', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    m.interim(1, 1, 'uh', 300);
    expect(m.discard(1)).toMatchObject({ type: 'final', text: 'uh' });
    m.begin(2, 1000, false);
    expect(m.discard(2)).toBeUndefined();
  });

  test('flush finalises every utterance that still shows an interim', () => {
    const m = new TranscriptMerger();
    m.begin(1, 0, false);
    m.interim(1, 1, 'unfinished sentence', 700);
    expect(m.flush()).toEqual([{ type: 'final', segKey: 'loc1', text: 'unfinished sentence', t0: 0, t1: 700 }]);
  });
});

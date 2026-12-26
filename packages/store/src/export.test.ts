import { describe, expect, test } from 'bun:test';
import { exportSession, EXPORT_FORMATS, formatClock, wrapText, type ExportLabels } from './export';
import type { SessionBundle } from './history';
import { person, segment, session, sound } from './testFixtures';

const labels: ExportLabels = {
  date: 'Datum',
  language: 'Sprache',
  engine: 'Engine',
  participants: 'Beteiligte',
  unknownSpeaker: 'Unbekannt',
  sound: 'Geräusch',
  duration: 'Dauer',
};
const opts = { locale: 'de', timeZone: 'UTC', labels };

const bundle: SessionBundle = {
  session: session('s1', {
    title: 'Arzt-Besuch: Müller & Söhne',
    participantIds: ['p1', 'p2'],
    endedAt: Date.UTC(2024, 4, 3, 14, 30) + 75_000,
  }),
  participants: [person('p1', 'Anna Schön'), person('p2', 'Ben <Boss>')],
  sources: [],
  segments: [
    segment('s1', 1000, { t1: 3500, speakerId: 'p1', text: 'Guten Morgen, wie geht es Ihnen heute?' }),
    segment('s2', 4000, { t1: 5000, speakerId: 'p1', text: 'Ich habe  Kopfschmerzen.\n' }),
    segment('s3', 5200, { t1: 5600, speakerId: 'p2', text: 'interim text', final: false }),
    segment('s4', 6000, { t1: 6000, speakerId: 'p2', text: 'Seit <drei> Tagen & mehr, schon über die ganze Woche hinweg so schlimm.' }),
    segment('s5', 9000, { t1: 9400, speakerId: 'p1', text: 'Okay.' }),
    segment('s6', 13000, { t1: 15000, speakerId: 'p1', text: 'Nehmen Sie das hier.' }),
    segment('s7', 16000, { t1: 18000, text: 'Danke.' }),
  ],
  soundEvents: [sound('e1', 6500, { label: 'Türklingel' })],
};

describe('txt', () => {
  test('exact output: turns merged within 3 s, interim dropped, sound events inline, unknown speaker label', () => {
    const r = exportSession(bundle, 'txt', opts);
    expect(r.content).toBe(
      [
        '[00:00:01] Anna Schön: Guten Morgen, wie geht es Ihnen heute? Ich habe Kopfschmerzen.',
        '[00:00:06] Ben <Boss>: Seit <drei> Tagen & mehr, schon über die ganze Woche hinweg so schlimm.',
        '[00:00:06] [Türklingel]',
        '[00:00:09] Anna Schön: Okay.',
        '[00:00:13] Anna Schön: Nehmen Sie das hier.',
        '[00:00:16] Unbekannt: Danke.',
        '',
      ].join('\n'),
    );
    expect(r.filename).toBe('arzt-besuch-mueller-soehne-2024-05-03.txt');
    expect(r.mime).toBe('text/plain;charset=utf-8');
  });

  test('merge boundary: a gap of exactly 3 s merges, 3.001 s does not; a different speaker never merges', () => {
    const mk = (gap: number, second: string | undefined) =>
      exportSession(
        {
          ...bundle,
          soundEvents: [],
          segments: [
            segment('a', 0, { t1: 1000, speakerId: 'p1', text: 'eins' }),
            segment('b', 1000 + gap, { t1: 5000 + gap, speakerId: second, text: 'zwei' }),
          ],
        },
        'txt',
        opts,
      ).content.trim().split('\n');
    expect(mk(3000, 'p1')).toEqual(['[00:00:00] Anna Schön: eins zwei']);
    expect(mk(3001, 'p1')).toHaveLength(2);
    expect(mk(100, 'p2')).toHaveLength(2);
    expect(mk(100, undefined)).toEqual(['[00:00:00] Anna Schön: eins', '[00:00:01] Unbekannt: zwei']);
  });

  test('a sound event breaks a turn; empty/blank segments and missing sound labels are handled', () => {
    const r = exportSession(
      {
        ...bundle,
        segments: [
          segment('a', 0, { speakerId: 'p1', text: 'vorher' }),
          segment('blank', 100, { speakerId: 'p1', text: '   ' }),
          segment('b', 1200, { speakerId: 'p1', text: 'nachher' }),
        ],
        soundEvents: [sound('e', 600, { label: ' ' })],
      },
      'txt',
      opts,
    );
    expect(r.content).toBe('[00:00:00] Anna Schön: vorher\n[00:00:00] [Geräusch]\n[00:00:01] Anna Schön: nachher\n');
  });

  test('hours do not wrap at 24 and empty sessions export as empty text', () => {
    expect(formatClock(100 * 3600_000 + 61_999)).toBe('100:01:01');
    expect(exportSession({ ...bundle, segments: [], soundEvents: [] }, 'txt', opts).content).toBe('');
  });
});

describe('md', () => {
  test('exact output with localized metadata and escaped markup', () => {
    const date = new Intl.DateTimeFormat('de', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(bundle.session.startedAt);
    const r = exportSession(bundle, 'md', opts);
    expect(r.content).toBe(
      [
        '# Arzt-Besuch: Müller & Söhne',
        '',
        `- **Datum:** ${date}`,
        '- **Sprache:** de-DE',
        '- **Engine:** webspeech',
        '- **Beteiligte:** Anna Schön, Ben \\<Boss\\>',
        '- **Dauer:** 00:01:15',
        '',
        '**Anna Schön** _(00:00:01)_',
        '',
        'Guten Morgen, wie geht es Ihnen heute? Ich habe Kopfschmerzen.',
        '',
        '**Ben \\<Boss\\>** _(00:00:06)_',
        '',
        'Seit \\<drei\\> Tagen & mehr, schon über die ganze Woche hinweg so schlimm.',
        '',
        '> 🔔 Türklingel',
        '',
        '**Anna Schön** _(00:00:09)_',
        '',
        'Okay.',
        '',
        '**Anna Schön** _(00:00:13)_',
        '',
        'Nehmen Sie das hier.',
        '',
        '**Unbekannt** _(00:00:16)_',
        '',
        'Danke.',
        '',
      ].join('\n'),
    );
    expect(r.filename.endsWith('.md')).toBe(true);
  });

  test('date follows the locale; duration line only with a label; untitled sessions use the fallback title', () => {
    const en = exportSession(
      { ...bundle, session: { ...bundle.session, title: ' ' } },
      'md',
      { locale: 'en', timeZone: 'UTC', labels: { ...labels, duration: undefined, title: 'Conversation' } },
    ).content;
    expect(en.startsWith('# Conversation\n')).toBe(true);
    expect(en).toContain(new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(bundle.session.startedAt));
    expect(en).not.toContain('Dauer');
  });

  test('markdown block syntax at the start of a turn is neutralised', () => {
    const out = exportSession(
      { ...bundle, soundEvents: [], segments: [segment('a', 0, { speakerId: 'p1', text: '- not a list *and* _not_ emphasis' })] },
      'md',
      opts,
    ).content;
    expect(out).toContain('\\- not a list \\*and\\* \\_not\\_ emphasis');
  });
});

describe('srt', () => {
  test('exact output: numbering, comma timestamps, wrapping, derived and clamped durations, speaker prefix, sound cue', () => {
    const r = exportSession(bundle, 'srt', opts);
    expect(r.content).toBe(
      [
        '1',
        '00:00:01,000 --> 00:00:03,500',
        'Anna Schön: Guten Morgen, wie geht es',
        'Ihnen heute?',
        '',
        '2',
        // 1.0 s is too short: derived max(1.2 s, 23 chars / 15) = 1.534 s
        '00:00:04,000 --> 00:00:05,534',
        'Anna Schön: Ich habe Kopfschmerzen.',
        '',
        '3',
        // t1 == t0: derived 4.67 s but clamped to the next cue start (6.5 s)
        '00:00:06,000 --> 00:00:06,500',
        'Ben <Boss>: Seit <drei> Tagen & mehr,',
        'schon über die ganze Woche hinweg so',
        'schlimm.',
        '',
        '4',
        '00:00:06,500 --> 00:00:07,700',
        '[Türklingel]',
        '',
        '5',
        '00:00:09,000 --> 00:00:10,200',
        'Anna Schön: Okay.',
        '',
        '6',
        '00:00:13,000 --> 00:00:15,000',
        'Anna Schön: Nehmen Sie das hier.',
        '',
        '7',
        '00:00:16,000 --> 00:00:18,000',
        'Unbekannt: Danke.',
        '',
      ].join('\n'),
    );
    expect(r.mime).toBe('application/x-subrip;charset=utf-8');
    for (const line of r.content.split('\n')) expect(Array.from(line).length).toBeLessThanOrEqual(42);
  });

  test('hour roll-over, millisecond rounding and unsorted input', () => {
    const out = exportSession(
      {
        ...bundle,
        soundEvents: [],
        segments: [
          segment('b', 3_725_001.6, { t1: 3_726_999.4, speakerId: 'p1', text: 'später' }),
          segment('a', 0, { t1: 2000, speakerId: 'p1', text: 'früher' }),
        ],
      },
      'srt',
      opts,
    ).content;
    expect(out).toContain('1\n00:00:00,000 --> 00:00:02,000\nAnna Schön: früher');
    expect(out).toContain('2\n01:02:05,002 --> 01:02:06,999\nAnna Schön: später');
  });

  test('empty session gives an empty file', () => {
    expect(exportSession({ ...bundle, segments: [], soundEvents: [] }, 'srt', opts).content).toBe('');
  });
});

describe('vtt', () => {
  test('exact output: header, dot timestamps, voice tags, escaping, sound cue', () => {
    const r = exportSession(bundle, 'vtt', opts);
    expect(r.content).toBe(
      [
        'WEBVTT',
        '',
        '00:00:01.000 --> 00:00:03.500',
        '<v Anna Schön>Guten Morgen, wie geht es Ihnen heute?</v>',
        '',
        '00:00:04.000 --> 00:00:05.534',
        '<v Anna Schön>Ich habe Kopfschmerzen.</v>',
        '',
        '00:00:06.000 --> 00:00:06.500',
        '<v Ben &lt;Boss&gt;>Seit &lt;drei&gt; Tagen &amp; mehr, schon über die',
        'ganze Woche hinweg so schlimm.</v>',
        '',
        '00:00:06.500 --> 00:00:07.700',
        '[Türklingel]',
        '',
        '00:00:09.000 --> 00:00:10.200',
        '<v Anna Schön>Okay.</v>',
        '',
        '00:00:13.000 --> 00:00:15.000',
        '<v Anna Schön>Nehmen Sie das hier.</v>',
        '',
        '00:00:16.000 --> 00:00:18.000',
        '<v Unbekannt>Danke.</v>',
        '',
      ].join('\n'),
    );
    expect(r.mime).toBe('text/vtt;charset=utf-8');
  });

  test('an empty session is a valid header-only file', () => {
    expect(exportSession({ ...bundle, segments: [], soundEvents: [] }, 'vtt', opts).content).toBe('WEBVTT\n\n');
  });
});

describe('json', () => {
  test('full-fidelity document with final segments only', () => {
    const detailed = segment('d', 100, {
      speakerId: 'p2',
      text: 'Grüße',
      candidates: [{ speakerId: 'p2', p: 0.8, evidence: { windows: 2, profileCos: 0.7 } }],
      p1: 0.8,
      margin: 0.6,
      attribution: 'profile',
      words: [{ text: 'Grüße', t0: 100, t1: 400, confidence: 0.9 }],
    });
    const input = { ...bundle, segments: [detailed, segment('i', 200, { final: false })], soundEvents: [sound('e', 50)] };
    const r = exportSession(input, 'json', opts);
    expect(r.content.endsWith('\n')).toBe(true);
    expect(r.content).toContain('\n  "format"');
    const parsed = JSON.parse(r.content);
    expect(parsed).toEqual({
      format: 'desk-conversations-session',
      version: 1,
      session: JSON.parse(JSON.stringify(input.session)),
      participants: JSON.parse(JSON.stringify(input.participants)),
      sources: [],
      segments: [JSON.parse(JSON.stringify(detailed))],
      soundEvents: [JSON.parse(JSON.stringify(input.soundEvents[0]))],
    });
    expect(r.mime).toBe('application/json;charset=utf-8');
    expect(r.filename.endsWith('.json')).toBe(true);
  });
});

describe('filenames and metadata', () => {
  test('slugs transliterate umlauts, strip symbols and fall back; the date uses the given zone', () => {
    const name = (title: string, startedAt = bundle.session.startedAt, timeZone = 'UTC') =>
      exportSession({ ...bundle, session: { ...bundle.session, title, startedAt } }, 'txt', { ...opts, timeZone }).filename;
    expect(name('Größe ÄÖÜ: ß!')).toBe('groesse-aeoeue-ss-2024-05-03.txt');
    expect(name('  ')).toBe('session-2024-05-03.txt');
    expect(name('日本語')).toBe('session-2024-05-03.txt');
    expect(name('x'.repeat(200)).length).toBeLessThan(80);
    const lateNight = Date.UTC(2024, 4, 3, 23, 30);
    expect(name('T', lateNight, 'UTC')).toBe('t-2024-05-03.txt');
    expect(name('T', lateNight, 'Europe/Berlin')).toBe('t-2024-05-04.txt');
  });

  test('EXPORT_FORMATS lists every format once with its extension', () => {
    expect(EXPORT_FORMATS.map((f) => f.id)).toEqual(['txt', 'md', 'srt', 'vtt', 'json']);
    for (const f of EXPORT_FORMATS) {
      const r = exportSession(bundle, f.id, opts);
      expect(r.filename.endsWith(`.${f.extension}`)).toBe(true);
      expect(r.mime).toBe(f.mime);
    }
  });
});

describe('wrapText', () => {
  test('greedy wrap at 42 code points, collapsing whitespace', () => {
    expect(wrapText('  a   b\n c ')).toEqual(['a b c']);
    const text = 'Dies ist ein längerer Satz mit Umlauten: äöü, der umgebrochen werden muss.';
    const lines = wrapText(text);
    expect(lines).toEqual(['Dies ist ein längerer Satz mit Umlauten:', 'äöü, der umgebrochen werden muss.']);
    expect(lines.every((l) => Array.from(l).length <= 42)).toBe(true);
  });

  test('over-long words are split, and astral characters count once', () => {
    expect(wrapText('x'.repeat(100))).toEqual(['x'.repeat(42), 'x'.repeat(42), 'x'.repeat(16)]);
    expect(wrapText(`ab ${'x'.repeat(41)}`)).toEqual(['ab', 'x'.repeat(41)]);
    expect(wrapText('😀'.repeat(42))).toEqual(['😀'.repeat(42)]);
    expect(wrapText('')).toEqual([]);
  });
});

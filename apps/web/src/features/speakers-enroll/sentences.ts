/**
 * Enrollment sentences (§5.3): each is ~25 words (≈ 8–10 s of natural speech) and chosen to be phonetically varied
 * (plosives, sibilants, nasals, open and closed vowels; the German ones cover ä ö ü ß). They contain no names and no
 * numbers, so there is only one way to read them aloud.
 */
export type SentenceLanguage = 'de' | 'en';

export const SENTENCES: Readonly<Record<SentenceLanguage, readonly string[]>> = {
  en: [
    'The quick brown fox jumps over the lazy dog, while a gentle breeze moves through the quiet garden and the children watch the clouds drift slowly across the afternoon sky.',
    'Please call me when the train arrives, because I would like to buy fresh bread, some yellow cheese and a bunch of juicy grapes before the shops close this evening.',
    'Whenever we visit the lake, we pack warm jackets, a big thermos of coffee and a few sandwiches, then we walk along the shore and listen to the water.',
    'The puppy next door chewed a wooden spoon, knocked over a vase full of flowers, and then fell asleep right in the middle of the kitchen floor.',
    'Quiet voices, loud laughter, a ringing phone and the zip of a jacket: every day is full of sounds, and today I am simply reading some of them out loud.',
  ],
  de: [
    'Zwölf Boxkämpfer jagen Viktor quer über den großen Sylter Deich, während draußen ein sanfter Wind durch die Bäume weht und die Möwen über dem Wasser schreien.',
    'Heute Morgen habe ich frische Brötchen, würzigen Käse und süße Trauben gekauft, weil meine Familie am Wochenende zum gemeinsamen Frühstück zu Besuch kommt.',
    'Wenn wir am See ankommen, ziehen wir warme Jacken an, schenken heißen Kaffee ein und gehen langsam am Ufer entlang, bis die Sonne hinter den Hügeln untergeht.',
    'Der kleine Hund unserer Nachbarn hat einen Holzlöffel zerkaut, eine Vase voller Blumen umgeworfen und ist dann mitten in der Küche friedlich eingeschlafen.',
    'Leise Stimmen, lautes Lachen, ein klingelndes Telefon und das ferne Rauschen der Straße: Jeder Tag ist voller Geräusche, und heute lese ich einige davon laut vor.',
  ],
};

/** `de`, `de-AT`, `de-CH` … → German sentences; every other speech language falls back to English. */
export function sentenceLanguage(speechLanguage: string): SentenceLanguage {
  return /^de(?:[-_]|$)/i.test(speechLanguage.trim()) ? 'de' : 'en';
}

/**
 * The sentence for the `personIndex`-th person (0-based) on their `attempt`-th take (0-based): neighbours in the queue
 * get different sentences, and every retake moves on to the next one. The result is deterministic.
 */
export function pickSentence(language: SentenceLanguage, personIndex: number, attempt: number): { index: number; text: string } {
  const list = SENTENCES[language];
  const index = (((personIndex + attempt) % list.length) + list.length) % list.length;
  return { index, text: list[index]! };
}

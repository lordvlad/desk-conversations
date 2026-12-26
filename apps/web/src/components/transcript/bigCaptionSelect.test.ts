import { describe, expect, test } from 'bun:test';
import { BIG_CAPTION_MAX_CHARS, selectBigCaption, type CaptionSeg } from './bigCaptionSelect';

const s = (speakerId: string | undefined, t0: number, text: string, final = true): CaptionSeg => ({
  speakerId,
  t0,
  t1: t0 + 500,
  text,
  final,
});
const pick = (list: (CaptionSeg | undefined)[], hideInterim = false) =>
  selectBigCaption(list.length, (i) => list[i], { hideInterim });

describe('selectBigCaption', () => {
  test('nothing to show', () => {
    expect(pick([])).toBeUndefined();
    expect(pick([s('a', 0, '   ')])).toBeUndefined();
  });

  test('shows the current turn only: consecutive segments of the newest speaker', () => {
    const r = pick([s('a', 0, 'Hello.'), s('b', 1000, 'Hi there.'), s('b', 2000, 'How are you?')]);
    expect(r).toEqual({ speakerId: 'b', text: 'Hi there. How are you?', interim: false });
  });

  test('a long pause or a sound event slot (undefined) does not hide the turn; a speaker change resets it', () => {
    const r = pick([s('a', 0, 'one'), undefined, s('a', 1000, 'two')]);
    expect(r?.text).toBe('one two');
    expect(pick([s('a', 0, 'one'), s('a', 20_000, 'two')])?.text).toBe('two');
  });

  test('interim text is shown live', () => {
    const r = pick([s('a', 0, 'Hello.'), s('a', 1000, 'how ar', false)]);
    expect(r).toEqual({ speakerId: 'a', text: 'Hello. how ar', interim: true });
  });

  test('hideInterim shows the latest final instead of the interim', () => {
    const r = pick([s('a', 0, 'Hello.'), s('a', 1000, 'how ar', false)], true);
    expect(r).toEqual({ speakerId: 'a', text: 'Hello.', interim: false });
  });

  test('hideInterim never yields an empty screen: falls back to interim when there is no final at all', () => {
    const r = pick([s('a', 0, 'Hel', false)], true);
    expect(r).toEqual({ speakerId: 'a', text: 'Hel', interim: true });
  });

  test('hideInterim falls back to an earlier speaker’s final rather than showing nothing', () => {
    const r = pick([s('a', 0, 'Earlier final.'), s('b', 1000, 'typing', false)], true);
    expect(r).toEqual({ speakerId: 'a', text: 'Earlier final.', interim: false });
  });

  test('bounds the amount of text', () => {
    const list = Array.from({ length: 200 }, (_, i) => s('a', i * 100, 'word '.repeat(10)));
    const r = pick(list)!;
    expect(r.text.length).toBeLessThan(BIG_CAPTION_MAX_CHARS + 100);
  });
});

/**
 * Kölner Phonetik (Hans Joachim Postel, 1969) — phonetic encoding for German words and names.
 * Returns a digit string; equal codes mean "sounds alike". Umlauts and ß are folded; non-letters are ignored.
 * Verified against Apache Commons Codec 1.17 `ColognePhonetic` (see `cologne.test.ts`).
 */

const FOLD: Record<string, string> = { Ä: 'A', Ö: 'O', Ü: 'U', ß: 'SS', ẞ: 'SS' };

function normalise(input: string): string {
  // decompose so "é" → "e", but keep the German umlauts via the FOLD table first
  let s = input.toUpperCase().replace(/[ÄÖÜẞß]/g, (c) => FOLD[c] ?? c);
  s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return s.replace(/[^A-Z]/g, '');
}

export function colognePhonetic(input: string): string {
  const w = normalise(input);
  if (w === '') return '';
  const codes: string[] = [];
  for (let i = 0; i < w.length; i++) {
    const c = w[i] as string;
    const prev = i > 0 ? (w[i - 1] as string) : '';
    const next = i + 1 < w.length ? (w[i + 1] as string) : '';
    let code: string;
    switch (c) {
      case 'A':
      case 'E':
      case 'I':
      case 'J':
      case 'O':
      case 'U':
      case 'Y':
        code = '0';
        break;
      case 'H':
        code = '';
        break;
      case 'B':
        code = '1';
        break;
      case 'P':
        code = next === 'H' ? '3' : '1';
        break;
      case 'D':
      case 'T':
        code = 'CSZ'.includes(next) && next !== '' ? '8' : '2';
        break;
      case 'F':
      case 'V':
      case 'W':
        code = '3';
        break;
      case 'G':
      case 'K':
      case 'Q':
        code = '4';
        break;
      case 'C':
        if (i === 0) code = next !== '' && 'AHKLOQRUX'.includes(next) ? '4' : '8';
        else if (prev === 'S' || prev === 'Z') code = '8';
        else code = next !== '' && 'AHKOQUX'.includes(next) ? '4' : '8';
        break;
      case 'X':
        code = prev !== '' && 'CKQ'.includes(prev) ? '8' : '48';
        break;
      case 'L':
        code = '5';
        break;
      case 'M':
      case 'N':
        code = '6';
        break;
      case 'R':
        code = '7';
        break;
      case 'S':
      case 'Z':
        code = '8';
        break;
      default:
        code = '';
    }
    codes.push(code);
  }
  // 1. collapse runs of the same digit, (H produces no code and does not break a run: it is skipped before this step)
  const flat = codes.join('');
  let collapsed = '';
  for (const ch of flat) if (ch !== collapsed[collapsed.length - 1]) collapsed += ch;
  // 2. drop all vowels ("0") except at the beginning
  return collapsed[0] === '0' ? `0${collapsed.slice(1).replace(/0/g, '')}` : collapsed.replace(/0/g, '');
}

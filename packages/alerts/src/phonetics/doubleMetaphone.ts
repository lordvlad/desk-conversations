/**
 * Double Metaphone (Lawrence Philips, 2000) — phonetic encoding for English (and anglicised foreign) names.
 *
 * Independent implementation of the published rule set; its output is verified against Apache Commons Codec 1.17
 * `DoubleMetaphone` on ~650 first names/surnames (see `doubleMetaphone.test.ts` for the pinned vectors).
 * Returns two codes: the most likely pronunciation (`primary`) and the main alternative (`alternate`, equal to
 * `primary` when the word has none). Both are truncated to `maxLength` characters (default 4, the classic setting).
 */

export type DoubleMetaphoneCodes = { primary: string; alternate: string };

const VOWELS = 'AEIOUY';
const isVowelChar = (c: string): boolean => c !== '' && VOWELS.includes(c);

export function doubleMetaphone(input: string, maxLength = 4): DoubleMetaphoneCodes {
  const word = input.trim().toUpperCase();
  if (word === '') return { primary: '', alternate: '' };
  const len = word.length;
  const last = len - 1;
  let primary = '';
  let alternate = '';
  const add = (p: string, a: string = p): void => {
    primary += p;
    alternate += a;
  };
  const at = (i: number): string => (i >= 0 && i < len ? (word[i] as string) : '');
  /** `word.substr(start, length)` is one of `options` (negative start never matches, as in the reference) */
  const is = (start: number, length: number, ...options: string[]): boolean => {
    if (start < 0 || start >= len) return false;
    const s = word.substr(start, length);
    return options.includes(s);
  };
  const vowelAt = (i: number): boolean => isVowelChar(at(i));
  const slavoGermanic = word.includes('W') || word.includes('K') || word.includes('CZ') || word.includes('WITZ');

  let i = 0;
  if (is(0, 2, 'GN', 'KN', 'PN', 'WR', 'PS')) i = 1;
  if (at(0) === 'X') {
    add('S');
    i = 1;
  }

  while (i < len && (primary.length < maxLength || alternate.length < maxLength)) {
    const c = at(i);
    switch (c) {
      case 'A':
      case 'E':
      case 'I':
      case 'O':
      case 'U':
      case 'Y':
        if (i === 0) add('A');
        i += 1;
        break;
      case 'B':
        add('P');
        i += at(i + 1) === 'B' ? 2 : 1;
        break;
      case 'Ç':
        add('S');
        i += 1;
        break;
      case 'C':
        i = handleC(i);
        break;
      case 'D':
        if (is(i, 2, 'DG')) {
          if (is(i + 2, 1, 'I', 'E', 'Y')) {
            add('J');
            i += 3;
          } else {
            add('TK');
            i += 2;
          }
        } else if (is(i, 2, 'DT', 'DD')) {
          add('T');
          i += 2;
        } else {
          add('T');
          i += 1;
        }
        break;
      case 'F':
        add('F');
        i += at(i + 1) === 'F' ? 2 : 1;
        break;
      case 'G':
        i = handleG(i);
        break;
      case 'H':
        if ((i === 0 || vowelAt(i - 1)) && vowelAt(i + 1)) {
          add('H');
          i += 2;
        } else i += 1;
        break;
      case 'J':
        i = handleJ(i);
        break;
      case 'K':
        add('K');
        i += at(i + 1) === 'K' ? 2 : 1;
        break;
      case 'L':
        if (at(i + 1) === 'L') {
          if (isSpanishLL(i)) {
            add('L', '');
            i += 2;
            break;
          }
          i += 2;
        } else i += 1;
        add('L');
        break;
      case 'M':
        add('M');
        i += isDumbMb(i) || at(i + 1) === 'M' ? 2 : 1;
        break;
      case 'N':
        add('N');
        i += at(i + 1) === 'N' ? 2 : 1;
        break;
      case 'Ñ':
        add('N');
        i += 1;
        break;
      case 'P':
        if (at(i + 1) === 'H') {
          add('F');
          i += 2;
        } else {
          add('P');
          i += is(i + 1, 1, 'P', 'B') ? 2 : 1;
        }
        break;
      case 'Q':
        add('K');
        i += at(i + 1) === 'Q' ? 2 : 1;
        break;
      case 'R':
        if (i === last && !slavoGermanic && is(i - 2, 2, 'IE') && !is(i - 4, 2, 'ME', 'MA')) add('', 'R');
        else add('R');
        i += at(i + 1) === 'R' ? 2 : 1;
        break;
      case 'S':
        i = handleS(i);
        break;
      case 'T':
        i = handleT(i);
        break;
      case 'V':
        add('F');
        i += at(i + 1) === 'V' ? 2 : 1;
        break;
      case 'W':
        i = handleW(i);
        break;
      case 'X':
        if (!(i === last && (is(i - 3, 3, 'IAU', 'EAU') || is(i - 2, 2, 'AU', 'OU')))) add('KS');
        i += is(i + 1, 1, 'C', 'X') ? 2 : 1;
        break;
      case 'Z':
        if (at(i + 1) === 'H') {
          add('J');
          i += 2;
        } else {
          if (is(i + 1, 2, 'ZO', 'ZI', 'ZA') || (slavoGermanic && i > 0 && at(i - 1) !== 'T')) add('S', 'TS');
          else add('S');
          i += at(i + 1) === 'Z' ? 2 : 1;
        }
        break;
      default:
        i += 1;
    }
  }
  return { primary: primary.slice(0, maxLength), alternate: alternate.slice(0, maxLength) };

  // ───────── letter handlers (closures over the word state) ─────────

  function handleC(i: number): number {
    // Germanic "-ach-" (e.g. "bacher", "macher")
    if (
      i > 1 &&
      !vowelAt(i - 2) &&
      is(i - 1, 3, 'ACH') &&
      at(i + 2) !== 'I' &&
      (at(i + 2) !== 'E' || is(i - 2, 6, 'BACHER', 'MACHER'))
    ) {
      add('K');
      return i + 2;
    }
    if (i === 0 && is(i, 6, 'CAESAR')) {
      add('S');
      return i + 2;
    }
    if (is(i, 4, 'CHIA')) {
      add('K');
      return i + 2;
    }
    if (is(i, 2, 'CH')) {
      if (i > 0 && is(i, 4, 'CHAE')) {
        add('K', 'X');
      } else if (
        i === 0 &&
        (is(i + 1, 5, 'HARAC', 'HARIS') || is(i + 1, 3, 'HOR', 'HYM', 'HIA', 'HEM')) &&
        !is(0, 5, 'CHORE')
      ) {
        add('K');
      } else if (
        is(0, 4, 'VAN ', 'VON ') ||
        is(0, 3, 'SCH') ||
        is(i - 2, 6, 'ORCHES', 'ARCHIT', 'ORCHID') ||
        is(i + 2, 1, 'T', 'S') ||
        ((is(i - 1, 1, 'A', 'O', 'U', 'E') || i === 0) && (is(i + 2, 1, 'L', 'R', 'N', 'M', 'B', 'H', 'F', 'V', 'W', ' ') || i + 2 >= len))
      ) {
        add('K');
      } else if (i > 0) {
        if (is(0, 2, 'MC')) add('K');
        else add('X', 'K');
      } else add('X');
      return i + 2;
    }
    if (is(i, 2, 'CZ') && !is(i - 2, 4, 'WICZ')) {
      add('S', 'X');
      return i + 2;
    }
    if (is(i + 1, 3, 'CIA')) {
      add('X');
      return i + 3;
    }
    if (is(i, 2, 'CC') && !(i === 1 && at(0) === 'M')) {
      if (is(i + 2, 1, 'I', 'E', 'H') && !is(i + 2, 2, 'HU')) {
        if ((i === 1 && at(i - 1) === 'A') || is(i - 1, 5, 'UCCEE', 'UCCES')) add('KS');
        else add('X');
        return i + 3;
      }
      add('K');
      return i + 2;
    }
    if (is(i, 2, 'CK', 'CG', 'CQ')) {
      add('K');
      return i + 2;
    }
    if (is(i, 2, 'CI', 'CE', 'CY')) {
      if (is(i, 3, 'CIO', 'CIE', 'CIA')) add('S', 'X');
      else add('S');
      return i + 2;
    }
    add('K');
    if (is(i + 1, 2, ' C', ' Q', ' G')) return i + 3;
    if (is(i + 1, 1, 'C', 'K', 'Q') && !is(i + 1, 2, 'CE', 'CI')) return i + 2;
    return i + 1;
  }

  function handleG(i: number): number {
    if (at(i + 1) === 'H') {
      if (i > 0 && !vowelAt(i - 1)) {
        add('K');
        return i + 2;
      }
      if (i === 0) {
        add(at(i + 2) === 'I' ? 'J' : 'K');
        return i + 2;
      }
      // Parker's rule (with some further refinements) — silent GH in "bough", "laugh", "cough" …
      if (
        (i > 1 && is(i - 2, 1, 'B', 'H', 'D')) ||
        (i > 2 && is(i - 3, 1, 'B', 'H', 'D')) ||
        (i > 3 && is(i - 4, 1, 'B', 'H'))
      ) {
        return i + 2;
      }
      if (i > 2 && at(i - 1) === 'U' && is(i - 3, 1, 'C', 'G', 'L', 'R', 'T')) add('F');
      else if (i > 0 && at(i - 1) !== 'I') add('K');
      return i + 2;
    }
    if (at(i + 1) === 'N') {
      if (i === 1 && vowelAt(0) && !slavoGermanic) add('KN', 'N');
      else if (!is(i + 2, 2, 'EY') && at(i + 1) !== 'Y' && !slavoGermanic) add('N', 'KN');
      else add('KN');
      return i + 2;
    }
    if (is(i + 1, 2, 'LI') && !slavoGermanic) {
      add('KL', 'L');
      return i + 2;
    }
    if (i === 0 && (at(i + 1) === 'Y' || is(i + 1, 2, 'ES', 'EP', 'EB', 'EL', 'EY', 'IB', 'IL', 'IN', 'IE', 'EI', 'ER'))) {
      add('K', 'J');
      return i + 2;
    }
    if (
      (is(i + 1, 2, 'ER') || at(i + 1) === 'Y') &&
      !is(0, 6, 'DANGER', 'RANGER', 'MANGER') &&
      !is(i - 1, 1, 'E', 'I') &&
      !is(i - 1, 3, 'RGY', 'OGY')
    ) {
      add('K', 'J');
      return i + 2;
    }
    if (is(i + 1, 1, 'E', 'I', 'Y') || is(i - 1, 4, 'AGGI', 'OGGI')) {
      if (is(0, 4, 'VAN ', 'VON ') || is(0, 3, 'SCH') || is(i + 1, 2, 'ET')) add('K');
      else if (is(i + 1, 4, 'IER ') || (is(i + 1, 3, 'IER') && i + 4 >= len)) add('J');
      else add('J', 'K');
      return i + 2;
    }
    add('K');
    return i + (at(i + 1) === 'G' ? 2 : 1);
  }

  function handleJ(i: number): number {
    if (is(i, 4, 'JOSE') || is(0, 4, 'SAN ')) {
      if ((i === 0 && (at(i + 4) === ' ' || len === 4)) || is(0, 4, 'SAN ')) add('H');
      else add('J', 'H');
      return i + 1;
    }
    if (i === 0 && !is(i, 4, 'JOSE')) add('J', 'A');
    else if (vowelAt(i - 1) && !slavoGermanic && (at(i + 1) === 'A' || at(i + 1) === 'O')) add('J', 'H');
    else if (i === last) add('J', '');
    else if (!is(i + 1, 1, 'L', 'T', 'K', 'S', 'N', 'M', 'B', 'Z') && !is(i - 1, 1, 'S', 'K', 'L')) add('J');
    return i + (at(i + 1) === 'J' ? 2 : 1);
  }

  function isSpanishLL(i: number): boolean {
    return (
      (i === len - 3 && is(i - 1, 4, 'ILLO', 'ILLA', 'ALLE')) ||
      ((is(last - 1, 2, 'AS', 'OS') || is(last, 1, 'A', 'O')) && is(i - 1, 4, 'ALLE'))
    );
  }

  function isDumbMb(i: number): boolean {
    return is(i - 1, 3, 'UMB') && (i + 1 === last || is(i + 2, 2, 'ER'));
  }

  function handleS(i: number): number {
    if (is(i - 1, 3, 'ISL', 'YSL')) return i + 1;
    if (i === 0 && is(i, 5, 'SUGAR')) {
      add('X', 'S');
      return i + 1;
    }
    if (is(i, 2, 'SH')) {
      if (is(i + 1, 4, 'HEIM', 'HOEK', 'HOLM', 'HOLZ')) add('S');
      else add('X');
      return i + 2;
    }
    if (is(i, 3, 'SIO', 'SIA') || is(i, 4, 'SIAN')) {
      if (slavoGermanic) add('S');
      else add('S', 'X');
      return i + 3;
    }
    if ((i === 0 && is(i + 1, 1, 'M', 'N', 'L', 'W')) || is(i + 1, 1, 'Z')) {
      add('S', 'X');
      return i + (is(i + 1, 1, 'Z') ? 2 : 1);
    }
    if (is(i, 2, 'SC')) {
      if (at(i + 2) === 'H') {
        if (is(i + 3, 2, 'OO', 'ER', 'EN', 'UY', 'ED', 'EM')) {
          if (is(i + 3, 2, 'ER', 'EN')) add('X', 'SK');
          else add('SK');
          return i + 3;
        }
        if (i === 0 && !vowelAt(3) && at(3) !== 'W') add('X', 'S');
        else add('X');
        return i + 3;
      }
      if (is(i + 2, 1, 'I', 'E', 'Y')) {
        add('S');
        return i + 3;
      }
      add('SK');
      return i + 3;
    }
    if (i === last && is(i - 2, 2, 'AI', 'OI')) add('', 'S');
    else add('S');
    return i + (is(i + 1, 1, 'S', 'Z') ? 2 : 1);
  }

  function handleT(i: number): number {
    if (is(i, 4, 'TION')) {
      add('X');
      return i + 3;
    }
    if (is(i, 3, 'TIA', 'TCH')) {
      add('X');
      return i + 3;
    }
    if (is(i, 2, 'TH') || is(i, 3, 'TTH')) {
      if (is(i + 2, 2, 'OM', 'AM') || is(0, 4, 'VAN ', 'VON ') || is(0, 3, 'SCH')) add('T');
      else add('0', 'T');
      return i + 2;
    }
    add('T');
    return i + (is(i + 1, 1, 'T', 'D') ? 2 : 1);
  }

  function handleW(i: number): number {
    if (is(i, 2, 'WR')) {
      add('R');
      return i + 2;
    }
    if (i === 0 && (vowelAt(i + 1) || is(i, 2, 'WH'))) {
      if (vowelAt(i + 1)) add('A', 'F');
      else add('A');
    }
    if ((i === last && vowelAt(i - 1)) || is(i - 1, 5, 'EWSKI', 'EWSKY', 'OWSKI', 'OWSKY') || is(0, 3, 'SCH')) {
      add('', 'F');
      return i + 1;
    }
    if (is(i, 4, 'WICZ', 'WITZ')) {
      add('TS', 'FX');
      return i + 4;
    }
    return i + 1;
  }
}

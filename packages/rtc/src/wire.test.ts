import { describe, expect, test } from 'bun:test';
import { NAME_MAX, encode, parseGuestMessage, parseHostMessage, sanitizeColor, sanitizeName } from './wire';

describe('guest input is untrusted', () => {
  test('names lose control/bidi characters, collapse whitespace and are length-capped', () => {
    expect(sanitizeName('  Anna\u202e  \n Müller\u0000 ')).toBe('Anna Müller');
    expect(sanitizeName('x'.repeat(500))).toHaveLength(NAME_MAX);
    expect(sanitizeName('   ')).toBe('Guest');
    expect(sanitizeName(42)).toBe('Guest');
    expect([...sanitizeName('😀'.repeat(100))].length).toBe(NAME_MAX);
  });

  test('colours must be #rrggbb or palette:N', () => {
    expect(sanitizeColor('palette:3')).toBe('palette:3');
    expect(sanitizeColor('palette:123')).toBe('#0072b2');
    expect(sanitizeColor('#AABBCC')).toBe('#aabbcc');
    expect(sanitizeColor('red; background:url(x)')).toBe('#0072b2');
  });

  test('hello is validated and normalised; unknown/oversized/non-JSON messages are dropped', () => {
    const ok = parseGuestMessage(JSON.stringify({ t: 'hello', v: 1, guestId: 'abcdefgh12', name: ' Ben ', color: '#112233', listenerOnly: true }));
    expect(ok).toEqual({ t: 'hello', v: 1, guestId: 'abcdefgh12', name: 'Ben', color: '#112233', listenerOnly: true, muted: false });
    expect(parseGuestMessage(JSON.stringify({ t: 'hello', guestId: 'no' }))).toBeUndefined();
    expect(parseGuestMessage('{"t":"evil"}')).toBeUndefined();
    expect(parseGuestMessage('nope')).toBeUndefined();
    expect(parseGuestMessage(JSON.stringify({ t: 'ping', n: 1, pad: 'x'.repeat(5000) }))).toBeUndefined();
  });

  test('host messages round-trip', () => {
    const msgs = [
      { t: 'approved', participantId: 'g_1', sharing: 'whole', info: { hostId: 'h', historyEnabled: true, title: 'T' } },
      { t: 'ops', ops: [{ op: 'clear' }] },
      { t: 'sharing', sharing: 'fromJoin' },
      { t: 'sharingDisabled' },
      { t: 'mic', accepted: false, reason: 'trackInput' },
      { t: 'ended' },
    ] as const;
    for (const m of msgs) expect(parseHostMessage(encode(m as never))).toEqual(m as never);
    expect(parseHostMessage('{"t":"approved"}')).toBeUndefined();
    expect(parseHostMessage('{"t":"sharing","sharing":"everything"}')).toBeUndefined();
  });
});

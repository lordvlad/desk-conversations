import { describe, expect, test } from 'bun:test';
import {
  EnvelopeError,
  createRoomCredentials,
  deriveSignalKey,
  deriveTrysteroPassword,
  fromBase64Url,
  openEnvelope,
  sealEnvelope,
  signalAad,
  toBase64Url,
} from './crypto';
import { buildJoinUrl, normalizeTurn, parseJoinParams, relayRoomUrl } from './join';

describe('room credentials', () => {
  test('secret is 128 random bits, room id 96 bits, both URL safe and unique', () => {
    const a = createRoomCredentials();
    const b = createRoomCredentials();
    expect(fromBase64Url(a.secret).length).toBe(16);
    expect(fromBase64Url(a.roomId).length).toBe(12);
    expect(a.secret).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.secret).not.toBe(b.secret);
    expect(a.roomId).not.toBe(b.roomId);
  });

  test('base64url round-trips arbitrary bytes and rejects other alphabets', () => {
    const bytes = new Uint8Array([0, 255, 254, 1, 2, 3, 250]);
    expect([...fromBase64Url(toBase64Url(bytes))]).toEqual([...bytes]);
    expect(() => fromBase64Url('ab+/=')).toThrow(EnvelopeError);
  });
});

describe('signaling envelope', () => {
  const { roomId, secret } = createRoomCredentials();
  const aad = signalAad(roomId);
  const sdp = { k: 'offer', sdp: 'v=0\r\no=- 46117 2 IN IP4 192.168.1.20\r\na=candidate:1 1 udp 2113937151 192.168.1.20 54400 typ host' };

  test('round-trips and hides the SDP / LAN address from the relay', async () => {
    const key = await deriveSignalKey(secret, roomId);
    const sealed = await sealEnvelope(key, sdp, aad);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('192.168');
    expect(sealed).not.toContain('IN IP4');
    expect(await openEnvelope(await deriveSignalKey(secret, roomId), sealed, aad)).toEqual(sdp);
  });

  test('uses a fresh IV for every message', async () => {
    const key = await deriveSignalKey(secret, roomId);
    expect(await sealEnvelope(key, sdp, aad)).not.toBe(await sealEnvelope(key, sdp, aad));
  });

  test('rejects a wrong secret, a wrong room (AAD / salt), tampering and malformed input', async () => {
    const key = await deriveSignalKey(secret, roomId);
    const sealed = await sealEnvelope(key, sdp, aad);
    const reason = async (p: Promise<unknown>) => ((await p.then(() => undefined, (e) => e)) as EnvelopeError | undefined)?.reason;

    expect(await reason(openEnvelope(await deriveSignalKey(createRoomCredentials().secret, roomId), sealed, aad))).toBe('auth');
    expect(await reason(openEnvelope(await deriveSignalKey(secret, 'other-room-id'), sealed, aad))).toBe('auth');
    expect(await reason(openEnvelope(key, sealed, signalAad('other-room')))).toBe('auth');

    const [v, iv, ct] = sealed.split('.');
    const flipped = ct!.slice(0, 4) + (ct![4] === 'A' ? 'B' : 'A') + ct!.slice(5);
    expect(await reason(openEnvelope(key, `${v}.${iv}.${flipped}`, aad))).toBe('auth');
    expect(await reason(openEnvelope(key, `v2.${iv}.${ct}`, aad))).toBe('version');
    expect(await reason(openEnvelope(key, 'garbage', aad))).toBe('malformed');
    expect(await reason(openEnvelope(key, `${v}.AAAA.${ct}`, aad))).toBe('malformed');
  });

  test('Trystero password is derived (not the secret) and bound to the room', async () => {
    const p = await deriveTrysteroPassword(secret, roomId);
    expect(p).not.toContain(secret);
    expect(p).toBe(await deriveTrysteroPassword(secret, roomId));
    expect(p).not.toBe(await deriveTrysteroPassword(secret, 'x'.repeat(16)));
  });
});

describe('join links', () => {
  const base = 'https://lordvlad.github.io/desk-conversations/';
  const c = createRoomCredentials();

  test('minimal link is `#join=<room>&k=<secret>` under the base URL', () => {
    const url = buildJoinUrl(base, c);
    expect(url).toBe(`${base}#join=${c.roomId}&k=${c.secret}`);
    expect(parseJoinParams(new URL(url).hash)).toEqual({ roomId: c.roomId, secret: c.secret });
  });

  test('carries relay, TURN and the public-signaling switch, and replaces an existing fragment', () => {
    const turn = [{ urls: ['turn:turn.example:3478', 'turns:turn.example:5349'], username: 'u', credential: 'p/w+1' }];
    const url = buildJoinUrl(`${base}#/live`, { ...c, relay: 'https://relay.example', turn, publicSignaling: false });
    expect(url.split('#').length).toBe(2);
    expect(parseJoinParams(new URL(url).hash)).toEqual({ ...c, relay: 'https://relay.example', turn, publicSignaling: false });
  });

  test('rejects malformed ids, junk relays and unparsable TURN', () => {
    expect(parseJoinParams('#join=short&k=also')).toBeUndefined();
    expect(parseJoinParams(`#join=${c.roomId}`)).toBeUndefined();
    expect(parseJoinParams(`#join=${c.roomId}&k=${c.secret}&r=javascript:alert(1)`)?.relay).toBeUndefined();
    expect(parseJoinParams(`#join=${c.roomId}&k=${c.secret}&t=%%%`)?.turn).toBeUndefined();
  });

  test('normalizeTurn accepts comma/space separated urls and drops non-ICE urls', () => {
    expect(normalizeTurn([{ urls: 'turn:a:3478, turns:a:5349 http://x', username: 'u', credential: 'c' }, { urls: 'http://nope' }, 7])).toEqual([
      { urls: ['turn:a:3478', 'turns:a:5349'], username: 'u', credential: 'c' },
    ]);
  });

  test('relayRoomUrl maps http(s) to ws(s) and keeps a base path', () => {
    expect(relayRoomUrl('https://r.example', 'abc')).toBe('wss://r.example/room/abc');
    expect(relayRoomUrl('http://127.0.0.1:8787/', 'a b')).toBe('ws://127.0.0.1:8787/room/a%20b');
    expect(relayRoomUrl('https://r.example/api/', 'abc')).toBe('wss://r.example/api/room/abc');
  });
});

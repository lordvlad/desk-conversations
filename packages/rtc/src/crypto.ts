/**
 * Room credentials and the signaling envelope (DESIGN §5.7, §11).
 *
 * The 128-bit room secret travels only in the join URL's fragment. Everything that crosses a signaling server
 * (SDP offers/answers, ICE candidates) is sealed with AES-256-GCM under a key derived from that secret with
 * HKDF-SHA256 (salt = room id), so a relay or public Nostr/torrent peer learns neither the SDP nor the
 * guest's network addresses. The sealed text additionally authenticates the room id and message purpose.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new EnvelopeError('malformed');
  const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4));
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type RoomCredentials = {
  /** public rendezvous id (96 random bits, base64url) */
  roomId: string;
  /** 128-bit secret (base64url) — URL fragment only */
  secret: string;
};

export function createRoomCredentials(): RoomCredentials {
  return {
    roomId: toBase64Url(crypto.getRandomValues(new Uint8Array(12))),
    secret: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
  };
}

export class EnvelopeError extends Error {
  constructor(public reason: 'malformed' | 'version' | 'auth') {
    super(`signaling envelope rejected: ${reason}`);
    this.name = 'EnvelopeError';
  }
}

async function hkdf(secret: string, roomId: string, info: string, bits: number): Promise<ArrayBuffer> {
  const ikm = await crypto.subtle.importKey('raw', fromBase64Url(secret) as BufferSource, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(roomId), info: enc.encode(info) },
    ikm,
    bits,
  );
}

/** AES-GCM key sealing signaling messages. */
export async function deriveSignalKey(secret: string, roomId: string): Promise<CryptoKey> {
  const raw = await hkdf(secret, roomId, 'dc-rtc/v1/signal', 256);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Password handed to Trystero (which encrypts its own SDP exchange with it); independent of the signal key. */
export async function deriveTrysteroPassword(secret: string, roomId: string): Promise<string> {
  return toBase64Url(new Uint8Array(await hkdf(secret, roomId, 'dc-rtc/v1/trystero', 256)));
}

const VERSION = 'v1';

/** `v1.<iv>.<ciphertext+tag>` (base64url). `aad` binds the envelope to its room and purpose. */
export async function sealEnvelope(key: CryptoKey, payload: unknown, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ct))}`;
}

export async function openEnvelope<T = unknown>(key: CryptoKey, sealed: string, aad: string): Promise<T> {
  const parts = sealed.split('.');
  if (parts.length !== 3) throw new EnvelopeError('malformed');
  if (parts[0] !== VERSION) throw new EnvelopeError('version');
  let iv: Uint8Array;
  let ct: Uint8Array;
  try {
    iv = fromBase64Url(parts[1]!);
    ct = fromBase64Url(parts[2]!);
  } catch {
    throw new EnvelopeError('malformed');
  }
  if (iv.length !== 12 || ct.length < 16) throw new EnvelopeError('malformed');
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aad) },
      key,
      ct as BufferSource,
    );
  } catch {
    throw new EnvelopeError('auth');
  }
  try {
    return JSON.parse(dec.decode(plain)) as T;
  } catch {
    throw new EnvelopeError('malformed');
  }
}

/** AAD for relay signaling envelopes of one room. */
export const signalAad = (roomId: string): string => `dc-rtc/v1/signal/${roomId}`;

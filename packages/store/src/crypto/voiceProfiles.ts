import type { VoiceProfile } from '@dc/core';
import { getDb, type VoiceProfileRecord } from '../db';
import { open, seal, VaultError } from './vault';

const aad = (id: string) => `voiceProfile:${id}`;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Header = {
  v: 1;
  id: string;
  name: string;
  tauAccept: number;
  createdAt: number;
  updatedAt: number;
  centroidLength: number;
  sampleLengths: number[];
};

/**
 * Plaintext layout (before sealing), all integers/floats little-endian:
 *
 *   [u32 headerLength][header: UTF-8 JSON `Header`][f32 × centroidLength][f32 × sampleLengths[0]]…
 *
 * The header carries everything but the vectors (including the speaker's name, which is why it is inside the
 * ciphertext); the float blobs follow back to back in the order centroid, samples[0], samples[1], …
 */
export function encodeVoiceProfile(p: VoiceProfile): Uint8Array {
  const header: Header = {
    v: 1,
    id: p.id,
    name: p.name,
    tauAccept: p.tauAccept,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    centroidLength: p.centroid.length,
    sampleLengths: p.samples.map((s) => s.length),
  };
  const headerBytes = encoder.encode(JSON.stringify(header));
  const floats = p.centroid.length + p.samples.reduce((n, s) => n + s.length, 0);
  const out = new Uint8Array(4 + headerBytes.length + floats * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.length, true);
  out.set(headerBytes, 4);
  let offset = 4 + headerBytes.length;
  for (const vec of [p.centroid, ...p.samples]) {
    for (let i = 0; i < vec.length; i++, offset += 4) view.setFloat32(offset, vec[i]!, true);
  }
  return out;
}

export function decodeVoiceProfile(bytes: Uint8Array): VoiceProfile {
  const bad = (msg: string) => new VaultError('bad-payload', `Voice profile payload is malformed: ${msg}`);
  if (bytes.length < 4) throw bad('too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(0, true);
  if (4 + headerLength > bytes.length) throw bad('header exceeds payload');
  let header: Header;
  try {
    header = JSON.parse(decoder.decode(bytes.subarray(4, 4 + headerLength))) as Header;
  } catch {
    throw bad('header is not JSON');
  }
  if (header.v !== 1) throw bad(`unsupported version ${String(header.v)}`);
  const lengths = [header.centroidLength, ...header.sampleLengths];
  const total = lengths.reduce((n, l) => n + l, 0);
  if (4 + headerLength + total * 4 !== bytes.length) throw bad('vector data size mismatch');
  let offset = 4 + headerLength;
  const vectors = lengths.map((len) => {
    const v = new Float32Array(len);
    for (let i = 0; i < len; i++, offset += 4) v[i] = view.getFloat32(offset, true);
    return v;
  });
  return {
    id: header.id,
    name: header.name,
    centroid: vectors[0]!,
    samples: vectors.slice(1),
    tauAccept: header.tauAccept,
    createdAt: header.createdAt,
    updatedAt: header.updatedAt,
  };
}

async function decryptRow(row: VoiceProfileRecord): Promise<VoiceProfile> {
  return decodeVoiceProfile(await open(row.ciphertext, row.iv, aad(row.id)));
}

export async function saveVoiceProfile(profile: VoiceProfile): Promise<void> {
  const { ciphertext, iv } = await seal(encodeVoiceProfile(profile), aad(profile.id));
  await getDb().voiceProfiles.put({
    id: profile.id,
    ciphertext,
    iv,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  });
}

export async function getVoiceProfile(id: string): Promise<VoiceProfile | undefined> {
  const row = await getDb().voiceProfiles.get(id);
  return row ? decryptRow(row) : undefined;
}

/** All profiles, oldest first. Throws `VaultError` if any row cannot be decrypted. */
export async function listVoiceProfiles(): Promise<VoiceProfile[]> {
  const rows = await getDb().voiceProfiles.orderBy('id').toArray();
  const profiles = await Promise.all(rows.map(decryptRow));
  return profiles.sort((a, b) => a.createdAt - b.createdAt);
}

export async function deleteVoiceProfile(id: string): Promise<void> {
  await getDb().voiceProfiles.delete(id);
}

/** Biometric data: the "delete all voiceprints" button. */
export async function deleteAllVoiceProfiles(): Promise<void> {
  await getDb().voiceProfiles.clear();
}

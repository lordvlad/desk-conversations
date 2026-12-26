import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { Sha256 } from './sha256';

const hex = (data: Uint8Array, chunk: number) => {
  const h = new Sha256();
  for (let i = 0; i < data.length; i += chunk) h.update(data.subarray(i, i + chunk));
  return h.digestHex();
};

describe('incremental SHA-256', () => {
  test('known vectors', () => {
    expect(hex(new Uint8Array(0), 1)).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hex(new TextEncoder().encode('abc'), 1)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), 7)).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  test('matches node:crypto for every length around block boundaries and any chunking', () => {
    const data = new Uint8Array(1000).map((_, i) => (i * 31 + 7) & 0xff);
    for (const len of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
      const want = createHash('sha256').update(data.subarray(0, len)).digest('hex');
      for (const chunk of [1, 5, 64, 100, 4096]) expect(hex(data.subarray(0, len), chunk)).toBe(want);
    }
  });

  test('one million "a"', () => {
    expect(hex(new Uint8Array(1_000_000).fill(97), 65536)).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });
});

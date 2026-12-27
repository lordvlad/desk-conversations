import { describe, expect, test } from 'bun:test';
import { buildJoinUrl, createRoomCredentials } from './index';
import { createQr, qrSvgPath } from './qr';

describe('QR', () => {
  test('a join link fits, with finder patterns in three corners and the 4-module quiet zone in the path', () => {
    const url = buildJoinUrl('https://lordvlad.github.io/desk-conversations/', {
      ...createRoomCredentials(),
      relay: 'https://relay.example.org',
      turn: [{ urls: 'turn:turn.example.org:3478', username: 'user', credential: 'secret-credential' }],
    });
    const m = createQr(url);
    expect(m.size).toBeGreaterThanOrEqual(33);
    const finder = (ox: number, oy: number) => {
      const rows = [];
      for (let y = 0; y < 7; y++) rows.push([...Array(7)].map((_, x) => (m.dark(ox + x, oy + y) ? '#' : '.')).join(''));
      return rows;
    };
    const expected = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
    expect(finder(0, 0)).toEqual(expected);
    expect(finder(m.size - 7, 0)).toEqual(expected);
    expect(finder(0, m.size - 7)).toEqual(expected);
    const { path, viewSize } = qrSvgPath(m);
    expect(viewSize).toBe(m.size + 8);
    expect(path.startsWith('M4 4h7v1')).toBe(true);
  });
});

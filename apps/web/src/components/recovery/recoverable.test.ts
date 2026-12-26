import { describe, expect, test } from 'bun:test';
import { countRecoverableSegments, partitionRecoverable } from './recoverable';

const seg = (text: string, final: boolean) => ({ text, final });

describe('countRecoverableSegments', () => {
  test('counts only final, non-blank captions', () => {
    expect(countRecoverableSegments([seg('hello', true), seg('  ', true), seg('typing', false), seg('world', true)])).toBe(2);
    expect(countRecoverableSegments([])).toBe(0);
  });
});

describe('partitionRecoverable', () => {
  test('separates sessions without captions', () => {
    const a = { session: { id: 'a' }, segments: [seg('hi', true)] };
    const b = { session: { id: 'b' }, segments: [seg('half a sent', false)] };
    const c = { session: { id: 'c' }, segments: [] };
    const { offer, empty } = partitionRecoverable([a, b, c]);
    expect(offer).toEqual([a]);
    expect(empty).toEqual([b, c]);
  });
});

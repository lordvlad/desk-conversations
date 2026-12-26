import { describe, expect, test } from 'bun:test';
import { matchRoute, parseHash, resolveRoute, type RouteDef } from './routes';

describe('parseHash', () => {
  test('hash paths with query', () => {
    const p = parseHash('#/history/abc?x=1');
    expect(p.path).toBe('/history/abc');
    expect(p.query.get('x')).toBe('1');
  });
  test('empty and root hashes are home; trailing slash is ignored', () => {
    expect(parseHash('').path).toBe('/');
    expect(parseHash('#/').path).toBe('/');
    expect(parseHash('#/live/').path).toBe('/live');
  });
  test('#join=…&k=… deep link maps to /join with the fragment as query (secret never leaves the fragment)', () => {
    const p = parseHash('#join=room123&k=s3cret');
    expect(p.path).toBe('/join');
    expect(p.query.get('join')).toBe('room123');
    expect(p.query.get('k')).toBe('s3cret');
  });
});

describe('matchRoute', () => {
  test('params, optional params and rejection of extra segments', () => {
    expect(matchRoute('/history/:id', '/history/a%20b')).toEqual({ id: 'a b' });
    expect(matchRoute('/settings/:section?', '/settings')).toEqual({});
    expect(matchRoute('/settings/:section?', '/settings/engines')).toEqual({ section: 'engines' });
    expect(matchRoute('/live', '/live/x')).toBeUndefined();
    expect(matchRoute('/history/:id', '/history')).toBeUndefined();
  });
  test('resolveRoute picks the first matching registered route', () => {
    const C = (() => null) as RouteDef['component'];
    const list: RouteDef[] = [
      { id: 'a', path: '/', component: C },
      { id: 'b', path: '/join', component: C },
    ];
    expect(resolveRoute(list, '#join=r&k=s')?.route.id).toBe('b');
    expect(resolveRoute(list, '#/nope')).toBeUndefined();
  });
});

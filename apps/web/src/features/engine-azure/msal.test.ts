import { describe, expect, test } from 'bun:test';
import { hasPendingRedirect } from './msal';

describe('hasPendingRedirect', () => {
  test('only an authorization response of a sign-in this app started', () => {
    expect(hasPendingRedirect('?code=abc&state=xyz', '#/settings/engines')).toBe(true);
    expect(hasPendingRedirect('?error=access_denied&state=xyz', '#/')).toBe(true);
    // nothing in sessionStorage: somebody else's ?code= (or a stale link) is left alone
    expect(hasPendingRedirect('?code=abc&state=xyz', null)).toBe(false);
    expect(hasPendingRedirect('', '#/')).toBe(false);
    expect(hasPendingRedirect('?code=abc', '#/')).toBe(false);
  });
});

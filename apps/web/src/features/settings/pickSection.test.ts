import { describe, expect, test } from 'bun:test';
import { pickSection } from './pickSection';

const sections = [{ id: 'general' }, { id: 'engines' }, { id: 'advanced' }];

describe('pickSection', () => {
  test('a known section from the URL wins on any screen', () => {
    expect(pickSection(sections, 'engines', true)).toBe('engines');
    expect(pickSection(sections, 'engines', false)).toBe('engines');
  });
  test('no or unknown section: first on wide screens, the list (undefined) on narrow ones', () => {
    expect(pickSection(sections, undefined, true)).toBe('general');
    expect(pickSection(sections, 'nope', true)).toBe('general');
    expect(pickSection(sections, undefined, false)).toBeUndefined();
    expect(pickSection(sections, 'nope', false)).toBeUndefined();
  });
  test('no sections at all', () => {
    expect(pickSection([], undefined, true)).toBeUndefined();
  });
});

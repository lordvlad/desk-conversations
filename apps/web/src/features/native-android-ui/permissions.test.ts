import { describe, expect, test } from 'bun:test';
import { notificationSettingsView, permissionView, permissionsCardItems } from './permissions';

describe('permissionView', () => {
  test('granted and unknown states render nothing', () => {
    expect(permissionView('microphone', 'granted')).toBeNull();
    expect(permissionView('microphone', undefined)).toBeNull();
  });
  test('prompt → rationale + allow; prompt-with-rationale → repeated rationale + allow; denied → settings', () => {
    expect(permissionView('microphone', 'prompt')).toEqual({ id: 'microphone', text: 'prompt', action: 'allow' });
    expect(permissionView('microphone', 'prompt-with-rationale')).toEqual({ id: 'microphone', text: 'promptAgain', action: 'allow' });
    expect(permissionView('microphone', 'denied')).toEqual({ id: 'microphone', text: 'denied', action: 'openSettings' });
  });
});

describe('permissionsCardItems', () => {
  test('empty when everything is granted', () => {
    expect(permissionsCardItems({ microphone: 'granted', notifications: 'granted' }, true)).toEqual([]);
  });
  test('microphone first, notifications only while keep-running is on', () => {
    const snap = { microphone: 'prompt', notifications: 'prompt' } as const;
    expect(permissionsCardItems(snap, true).map((i) => i.id)).toEqual(['microphone', 'notifications']);
    expect(permissionsCardItems(snap, false).map((i) => i.id)).toEqual(['microphone']);
  });
  test('a denied notification permission is not nagged about on the home card (settings explains it)', () => {
    expect(permissionsCardItems({ microphone: 'granted', notifications: 'denied' }, true)).toEqual([]);
    expect(permissionsCardItems({ microphone: 'denied', notifications: 'denied' }, true).map((i) => i.id)).toEqual(['microphone']);
  });
  test('failed checks (undefined) hide the card instead of showing a wrong state', () => {
    expect(permissionsCardItems({}, true)).toEqual([]);
  });
});

describe('notificationSettingsView', () => {
  test('hidden while keep-running is off', () => {
    expect(notificationSettingsView('denied', false)).toBeNull();
  });
  test('denied shows the settings explanation, granted a confirmation, prompt the rationale', () => {
    expect(notificationSettingsView('denied', true)).toEqual({ kind: 'view', view: { id: 'notifications', text: 'denied', action: 'openSettings' } });
    expect(notificationSettingsView('granted', true)).toEqual({ kind: 'granted' });
    expect(notificationSettingsView('prompt', true)).toEqual({ kind: 'view', view: { id: 'notifications', text: 'prompt', action: 'allow' } });
    expect(notificationSettingsView(undefined, true)).toBeNull();
  });
});

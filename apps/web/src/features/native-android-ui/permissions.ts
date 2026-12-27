import type { PermissionState } from '@capacitor/core';

export type PermissionId = 'microphone' | 'notifications';

/** What the card shows for one permission: a localized text (`android:permissions.<id>.<text>`) and the single action offered. */
export type PermissionView = {
  id: PermissionId;
  text: 'prompt' | 'promptAgain' | 'denied';
  action: 'allow' | 'openSettings';
};

/** Capacitor permission states per id; `undefined` = not (yet) known, e.g. the plugin call failed. */
export type PermissionSnapshot = Partial<Record<PermissionId, PermissionState>>;

/**
 * One permission → its view, or `null` when nothing is missing / nothing useful can be said.
 * - `prompt`: first request, with the rationale shown before the system dialog
 * - `prompt-with-rationale`: the user refused once; the rationale is repeated, a request is still possible
 * - `denied`: Android won't show the dialog any more → explain and send the user to the app settings
 */
export function permissionView(id: PermissionId, state: PermissionState | undefined): PermissionView | null {
  switch (state) {
    case 'prompt':
      return { id, text: 'prompt', action: 'allow' };
    case 'prompt-with-rationale':
      return { id, text: 'promptAgain', action: 'allow' };
    case 'denied':
      return { id, text: 'denied', action: 'openSettings' };
    default:
      return null;
  }
}

/**
 * Items of the home-screen permissions card, in display order. The microphone is always relevant; notifications
 * only while the keep-running option is on, and only before the first refusal (a refusal is explained in the
 * settings section instead, so the home screen doesn't nag on every visit).
 */
export function permissionsCardItems(snapshot: PermissionSnapshot, foregroundServiceEnabled: boolean): PermissionView[] {
  const items: PermissionView[] = [];
  const mic = permissionView('microphone', snapshot.microphone);
  if (mic) items.push(mic);
  if (foregroundServiceEnabled) {
    const n = permissionView('notifications', snapshot.notifications);
    if (n && n.action === 'allow') items.push(n);
  }
  return items;
}

/** Notification state as shown in the settings section next to the keep-running switch (`null` = nothing to add). */
export function notificationSettingsView(
  state: PermissionState | undefined,
  foregroundServiceEnabled: boolean,
): { kind: 'view'; view: PermissionView } | { kind: 'granted' } | null {
  if (!foregroundServiceEnabled) return null;
  if (state === 'granted') return { kind: 'granted' };
  const view = permissionView('notifications', state);
  return view ? { kind: 'view', view } : null;
}

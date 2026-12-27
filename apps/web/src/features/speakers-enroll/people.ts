import type { Participant } from '@dc/core';

/** "Me" first (the user is enrolled too, §5.3), everybody else in roster order. */
export function orderedPeople(list: readonly Participant[]): Participant[] {
  return [...list.filter((p) => p.isMe), ...list.filter((p) => !p.isMe)];
}

/**
 * Initially ticked people. A deep link (`/enroll?ids=a,b`) wins (unknown ids are dropped); otherwise everybody who has no
 * voice yet — and nobody when everybody is enrolled (re-recording is an explicit choice).
 */
export function defaultSelection(list: readonly Participant[], requested?: readonly string[]): string[] {
  const known = new Set(list.map((p) => p.id));
  if (requested && requested.length > 0) return requested.filter((id) => known.has(id));
  return orderedPeople(list)
    .filter((p) => !p.profileId)
    .map((p) => p.id);
}

/** `?ids=a,b` → `['a','b']` */
export function parseIds(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Where "Done" leads: only known origins, everything else is the start screen. */
export function backTarget(from: string | null | undefined): string {
  return from === 'participants' ? '/participants' : '/';
}

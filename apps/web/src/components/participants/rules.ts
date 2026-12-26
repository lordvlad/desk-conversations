import type { Participant, SpeakerPalette } from '@dc/core';
import { PALETTES, PALETTE_SIZE, paletteIndex } from '../../appearance/palettes';

/** The roster must never be empty: a session needs someone to attribute speech to. */
export function canDeleteParticipant(list: readonly Participant[], id: string): boolean {
  return list.length > 1 && list.some((p) => p.id === id);
}

/** Participants `fromId` can be merged into (everyone else). Merging needs at least two people. */
export function mergeTargets(list: readonly Participant[], fromId: string): Participant[] {
  return list.some((p) => p.id === fromId) ? list.filter((p) => p.id !== fromId) : [];
}

/**
 * Toggles "Me" with the invariant "at most one Me". Returns only the participants that changed (to be upserted).
 * Turning Me on also moves the participant to the right side (the "my own speech" convention, §5.3); any previous
 * Me is demoted but keeps its side.
 */
export function applyMe(list: readonly Participant[], id: string, isMe: boolean): Participant[] {
  const target = list.find((p) => p.id === id);
  if (!target) return [];
  if (!isMe) return target.isMe ? [{ ...target, isMe: false }] : [];
  const changed: Participant[] = list.filter((p) => p.id !== id && p.isMe).map((p) => ({ ...p, isMe: false }));
  if (!target.isMe || target.side !== 'right') changed.push({ ...target, isMe: true, side: 'right' });
  return changed;
}

/** First palette slot no participant uses yet (`palette:N`), cycling once all 8 are taken. */
export function nextPaletteColor(list: readonly Participant[]): string {
  const used = new Set(list.map((p) => paletteIndex(p.color)).filter((i): i is number => i !== undefined));
  for (let i = 0; i < PALETTE_SIZE; i++) if (!used.has(i)) return `palette:${i}`;
  return `palette:${list.length % PALETTE_SIZE}`;
}

/** `#rrggbb` for a participant colour (`palette:N` resolved against `palette`). Invalid input yields neutral grey. */
export function resolveParticipantColor(color: string, palette: SpeakerPalette): string {
  const index = paletteIndex(color);
  if (index !== undefined) return PALETTES[palette][index] ?? '#999999';
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '#999999';
}

/** Trimmed, de-duplicated (case-insensitive) aliases; an alias equal to the name carries no information. */
export function normalizeAliases(aliases: readonly string[], name: string): string[] {
  const seen = new Set([name.trim().toLocaleLowerCase()]);
  const out: string[] = [];
  for (const raw of aliases) {
    const alias = raw.trim();
    const key = alias.toLocaleLowerCase();
    if (!alias || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}

/** Counts of the most recent `limit` finished-or-running segments per speaker (hint: who spoke lately). */
export function recentSpeakerCounts(
  segments: readonly { speakerId?: string }[],
  limit = 30,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const seg of segments.slice(-limit)) {
    if (seg.speakerId) counts[seg.speakerId] = (counts[seg.speakerId] ?? 0) + 1;
  }
  return counts;
}

/** The newest `limit` segments of a transcript (timeline order), skipping sound events. */
export function lastSegments<S>(
  state: { timeline: readonly { kind: string; id: string }[]; segments: Readonly<Record<string, S | undefined>> },
  limit = 30,
): S[] {
  const out: S[] = [];
  for (let i = state.timeline.length - 1; i >= 0 && out.length < limit; i--) {
    const ref = state.timeline[i]!;
    const seg = ref.kind === 'segment' ? state.segments[ref.id] : undefined;
    if (seg) out.unshift(seg);
  }
  return out;
}

/** Up to two grapheme-ish initials for avatars without emoji. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = Array.from(parts[0] ?? '')[0] ?? '?';
  const second = parts.length > 1 ? (Array.from(parts[parts.length - 1]!)[0] ?? '') : '';
  return (first + second).toLocaleUpperCase();
}

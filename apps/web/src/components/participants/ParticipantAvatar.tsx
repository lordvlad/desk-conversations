import type { Participant } from '@dc/core';
import { readableTextColor } from '../../appearance/palettes';
import { useSettings } from '../../state/hooks';
import { initialsOf, resolveParticipantColor } from './rules';
import './participants.css';

export type ParticipantAvatarProps = {
  participant: Pick<Participant, 'name' | 'color' | 'avatar'>;
  /** px */
  size?: number;
};

/** Decorative colour disc with the avatar emoji (or initials). The name must be available as text next to it. */
export function ParticipantAvatar({ participant, size = 44 }: ParticipantAvatarProps) {
  const palette = useSettings((s) => s.appearance.speakerPalette);
  const bg = resolveParticipantColor(participant.color, palette);
  return (
    <span
      className="dc-avatar"
      aria-hidden
      style={{ width: size, height: size, background: bg, color: readableTextColor(bg), fontSize: size * 0.46 }}
    >
      {participant.avatar?.trim() || initialsOf(participant.name)}
    </span>
  );
}

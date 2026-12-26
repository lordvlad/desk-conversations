import { memo } from 'react';
import { useStore } from 'zustand';
import { IconBellRinging } from '@tabler/icons-react';
import { Timestamp } from './parts';
import { useTranscriptEnv } from './context';

/** Non-speech sound event (doorbell, alarm, …) as a centred system chip between the bubbles. */
export const SoundChip = memo(function SoundChip({ id }: { id: string }) {
  const { store, labels } = useTranscriptEnv();
  const event = useStore(store, (s) => s.soundEvents[id]);
  if (!event) return null;
  return (
    <div className="dc-sound-row">
      <div className="dc-sound" role="note">
        <IconBellRinging size="1em" stroke={2} aria-hidden="true" />
        <span className="dc-sr-only">{labels.soundPrefix} </span>
        <span className="dc-sound-label">{event.label}</span>
        <Timestamp ms={event.t0} kind="sound" />
      </div>
    </div>
  );
});

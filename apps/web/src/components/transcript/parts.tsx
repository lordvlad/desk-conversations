import { useMemo, type CSSProperties } from 'react';
import type { Participant } from '@dc/core';
import { formatTimestamp, isoDuration } from './format';
import { speakerColors } from './speakerStyle';
import { useTranscriptEnv } from './context';

/** Custom properties of one speaker; set on the turn element, consumed by `transcript.css`. */
export function useSpeakerStyle(participant: Participant | undefined): CSSProperties {
  const color = participant?.color;
  return useMemo(() => {
    const { bg, fg } = speakerColors(color);
    return { '--dc-turn-bg': bg, '--dc-turn-fg': fg } as CSSProperties;
  }, [color]);
}

/** Coloured speaker chip. Whether it is visible at all (`showNames`) is decided by CSS (`data-dc-names`). */
export function NameChip({ participant }: { participant: Participant | undefined }) {
  const { labels } = useTranscriptEnv();
  const avatar = participant?.avatar;
  return (
    <span className="dc-name">
      {avatar ? (
        <span className="dc-name-avatar" aria-hidden="true">
          {avatar}
        </span>
      ) : null}
      <span className="dc-name-text">{participant?.name ?? labels.unknownSpeaker}</span>
    </span>
  );
}

/** Time since session start. Which of the variants is shown follows `data-dc-timestamps` (CSS). */
export function Timestamp({ ms, kind }: { ms: number; kind: 'turn' | 'bubble' | 'sound' }) {
  const { labels } = useTranscriptEnv();
  return (
    <time className={`dc-ts dc-ts-${kind}`} dateTime={isoDuration(ms)}>
      <span className="dc-sr-only">{labels.timeAt} </span>
      {formatTimestamp(ms)}
    </time>
  );
}

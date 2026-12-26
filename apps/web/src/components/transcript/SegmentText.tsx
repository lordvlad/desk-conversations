import { memo, useMemo } from 'react';
import type { Word } from '@dc/core';
import { splitLowConfidence } from './format';

/**
 * Segment text. Low-confidence words (finals with per-word confidence) are wrapped in `.dc-lowconf`; whether they
 * are underlined is decided by CSS (`html[data-dc-lowconf=on]`), so toggling the setting never re-renders.
 */
export const SegmentText = memo(function SegmentText({
  text,
  words,
  edited,
}: {
  text: string;
  words: readonly Word[] | undefined;
  edited: boolean;
}) {
  const parts = useMemo(() => (edited ? undefined : splitLowConfidence(text, words)), [text, words, edited]);
  if (!parts) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) =>
        part.low ? (
          <span key={i} className="dc-lowconf">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
});

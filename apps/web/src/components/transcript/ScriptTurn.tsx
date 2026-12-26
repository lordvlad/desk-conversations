import { Fragment, memo } from 'react';
import { useStore } from 'zustand';
import type { Participant } from '@dc/core';
import type { BubbleContext, BubbleDecorationDef } from '../../ext/live';
import { SlotBoundary } from './SlotBoundary';
import { SegmentText } from './SegmentText';
import { applyDecorations, dataAttributes } from './decorations';
import { NameChip, Timestamp, useSpeakerStyle } from './parts';
import { useTranscriptEnv } from './context';
import type { TurnEntry } from './turns';

function inline(defs: readonly BubbleDecorationDef[], ctx: BubbleContext) {
  return defs.map((def) => (
    <SlotBoundary key={def.id} id={def.id}>
      <def.component segment={ctx.segment} participant={ctx.participant} />
    </SlotBoundary>
  ));
}

/**
 * Script mode is dense and inline, so only the inline decoration placements (`before-text`, `after-text`) are
 * rendered; `bubbleProps` still apply to the segment element.
 */
const ScriptSegment = memo(function ScriptSegment({ id, participant }: { id: string; participant: Participant | undefined }) {
  const { store, language, decorations, interactive } = useTranscriptEnv();
  const segment = useStore(store, (s) => s.segments[id]);
  if (!segment) return null;
  const ctx: BubbleContext = { segment, participant };
  const deco = applyDecorations(decorations, ctx);
  return (
    <span
      className={`dc-seg${deco.className}`}
      data-seg-id={id}
      data-final={segment.final ? 'true' : 'false'}
      tabIndex={interactive ? -1 : undefined}
      {...dataAttributes(deco.data)}
    >
      <Timestamp ms={segment.t0} kind="bubble" />
      {inline(deco['before-text'], ctx)}
      <span className="dc-text" lang={language}>
        <SegmentText text={segment.text} words={segment.words} edited={segment.edited} />
      </span>
      {inline(deco['after-text'], ctx)}
    </span>
  );
});

/** Script mode: one paragraph per turn, `Name: text text text`. */
export const ScriptTurn = memo(function ScriptTurn({ entry }: { entry: TurnEntry }) {
  const { store } = useTranscriptEnv();
  const participant = useStore(store, (s) => (entry.speakerId ? s.participants[entry.speakerId] : undefined));
  const firstT0 = useStore(store, (s) => s.segments[entry.ids[0]!]?.t0 ?? 0);
  const style = useSpeakerStyle(participant);
  return (
    <p
      className="dc-script-turn"
      data-unknown={participant ? undefined : 'true'}
      data-continued={entry.continued ? 'true' : undefined}
      style={style}
    >
      {entry.continued ? null : (
        <>
          <NameChip participant={participant} />
          <Timestamp ms={firstT0} kind="turn" />{' '}
        </>
      )}
      {entry.ids.map((id) => (
        <Fragment key={id}>
          <ScriptSegment id={id} participant={participant} />{' '}
        </Fragment>
      ))}
    </p>
  );
});

import { memo, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { Participant } from '@dc/core';
import type { BubbleContext, BubbleDecorationDef } from '../../ext/live';
import { SlotBoundary } from './SlotBoundary';
import { SegmentText } from './SegmentText';
import { applyDecorations, dataAttributes } from './decorations';
import { NameChip, Timestamp, useSpeakerStyle } from './parts';
import { useTranscriptEnv } from './context';
import type { TurnEntry } from './turns';

function renderDecorations(defs: readonly BubbleDecorationDef[], ctx: BubbleContext): ReactNode {
  if (defs.length === 0) return null;
  return defs.map((def) => (
    <SlotBoundary key={def.id} id={def.id}>
      <def.component segment={ctx.segment} participant={ctx.participant} />
    </SlotBoundary>
  ));
}

/** One bubble; subscribes to ITS segment only, so a text update re-renders exactly this component. */
export const Bubble = memo(function Bubble({ id, participant }: { id: string; participant: Participant | undefined }) {
  const { store, language, decorations, interactive } = useTranscriptEnv();
  const segment = useStore(store, (s) => s.segments[id]);
  if (!segment) return null;
  const ctx: BubbleContext = { segment, participant };
  const deco = applyDecorations(decorations, ctx);
  const final = segment.final ? 'true' : 'false';
  return (
    <div className="dc-row" data-final={final}>
      <div
        className={`dc-bubble${deco.className}`}
        data-seg-id={id}
        data-final={final}
        tabIndex={interactive ? -1 : undefined}
        {...dataAttributes(deco.data)}
      >
        {deco.header.length > 0 ? <div className="dc-deco dc-deco-header">{renderDecorations(deco.header, ctx)}</div> : null}
        <div className="dc-bubble-main">
          {renderDecorations(deco['before-text'], ctx)}
          <span className="dc-text" lang={language}>
            <SegmentText text={segment.text} words={segment.words} edited={segment.edited} />
          </span>
          {renderDecorations(deco['after-text'], ctx)}
        </div>
        <Timestamp ms={segment.t0} kind="bubble" />
        {deco.footer.length > 0 ? <div className="dc-deco dc-deco-footer">{renderDecorations(deco.footer, ctx)}</div> : null}
      </div>
    </div>
  );
});

/** A turn: speaker label once, then consecutive bubbles on the speaker's side. */
export const BubbleTurn = memo(function BubbleTurn({ entry }: { entry: TurnEntry }) {
  const { store } = useTranscriptEnv();
  const participant = useStore(store, (s) => (entry.speakerId ? s.participants[entry.speakerId] : undefined));
  const firstT0 = useStore(store, (s) => s.segments[entry.ids[0]!]?.t0 ?? 0);
  const style = useSpeakerStyle(participant);
  return (
    <div
      className="dc-turn"
      data-side={participant?.side ?? 'left'}
      data-unknown={participant ? undefined : 'true'}
      data-continued={entry.continued ? 'true' : undefined}
      style={style}
    >
      {entry.continued ? null : (
        <div className="dc-turn-head">
          <NameChip participant={participant} />
          <Timestamp ms={firstT0} kind="turn" />
        </div>
      )}
      {entry.ids.map((id) => (
        <Bubble key={id} id={id} participant={participant} />
      ))}
    </div>
  );
});

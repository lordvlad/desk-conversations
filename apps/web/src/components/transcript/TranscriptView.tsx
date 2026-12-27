import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@mantine/core';
import { IconArrowDown } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { DisplayMode } from '@dc/core';
import type { TranscriptStore } from '@dc/store';
import { bubbleDecorations } from '../../ext/live';
import { useSettings } from '../../state/hooks';
import { AssignSpeakerDialog } from './AssignSpeakerDialog';
import { BigCaption } from './BigCaption';
import { BubbleMenu } from './BubbleMenu';
import { BubbleTurn } from './BubbleTurn';
import { ScriptTurn } from './ScriptTurn';
import { SoundChip } from './SoundChip';
import { TranscriptEnvContext, useTranscriptEnv, useTranscriptStore, type TranscriptEnv } from './context';
import { transcriptToastStore } from './feedback';
import { TurnLayoutBuilder, type LayoutEntry } from './turns';
import { useBubbleTrigger, type BubbleMenuRequest } from './useBubbleTrigger';
import { useScrollFollow } from './useScrollFollow';
import { useZoomGestures } from './useZoomGestures';
import './transcript.css';

export type TranscriptViewProps = {
  /** long-press / context menu, keyboard navigation, pinch zoom (default `true`) */
  interactive?: boolean;
  /** follow the live edge and offer "Jump to live" (default `true`; history views pass `false`) */
  autoScroll?: boolean;
  /** overrides `appearance.displayMode` */
  mode?: DisplayMode;
  /** BCP-47 language of the spoken text (`lang` attribute); defaults to the transcript session's language */
  sessionLanguage?: string;
  /** shown, centred, while there is nothing to display */
  emptyState?: ReactNode;
};

/** Keeps the grouping of the transcript; yields the same object while only text changes. */
function useTurnLayout(store: TranscriptStore): readonly LayoutEntry[] {
  const builder = useMemo(() => new TurnLayoutBuilder(), [store]);
  return useStore(store, (s) => builder.update(s.timeline, s.segments)).entries;
}

const TranscriptList = memo(function TranscriptList({ entries, script }: { entries: readonly LayoutEntry[]; script: boolean }) {
  return (
    <>
      {entries.map((entry) => {
        if (entry.kind === 'sound') return <SoundChip key={entry.key} id={entry.id} />;
        return script ? <ScriptTurn key={entry.key} entry={entry} /> : <BubbleTurn key={entry.key} entry={entry} />;
      })}
    </>
  );
});

/** "…" shown after the last bubble while an interim hypothesis is pending (only visible with interim style "hidden until final"). */
function TypingIndicator() {
  const { store } = useTranscriptEnv();
  const pending = useStore(store, (s) => {
    const ref = s.timeline[s.timeline.length - 1];
    return ref?.kind === 'segment' && s.segments[ref.id]?.final === false;
  });
  if (!pending) return null;
  return (
    <div className="dc-typing" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

/**
 * Screen-reader channel for the live transcript: announces each *finalised* segment once (politely), instead of
 * every interim text change. The visible list itself is not a live region.
 */
function LiveAnnouncer() {
  const { store, labels, language } = useTranscriptEnv();
  const [items, setItems] = useState<{ key: number; text: string }[]>([]);
  useEffect(() => {
    let seen = store.getState().timeline.length;
    let counter = 0;
    const pending = new Set<string>();
    return store.subscribe((s) => {
      const len = s.timeline.length;
      if (len < seen) {
        pending.clear();
        setItems([]);
        seen = len;
        return;
      }
      const announce: string[] = [];
      const take = (id: string) => {
        const seg = s.segments[id];
        if (!seg) return;
        const who = (seg.speakerId ? s.participants[seg.speakerId]?.name : undefined) ?? labels.unknownSpeaker;
        announce.push(`${who}: ${seg.text}`);
      };
      for (let i = seen; i < len; i++) {
        const ref = s.timeline[i]!;
        if (ref.kind !== 'segment') continue;
        if (s.segments[ref.id]?.final) take(ref.id);
        else pending.add(ref.id);
      }
      seen = len;
      for (const id of pending) {
        const seg = s.segments[id];
        if (!seg) pending.delete(id);
        else if (seg.final) {
          pending.delete(id);
          take(id);
        }
      }
      if (announce.length > 0) {
        setItems((prev) => [...prev, ...announce.map((text) => ({ key: ++counter, text }))].slice(-4));
      }
    });
  }, [store, labels]);
  return (
    <div className="dc-sr-only" role="log" aria-live="polite" aria-relevant="additions">
      {items.map((item) => (
        <p key={item.key} lang={language}>
          {item.text}
        </p>
      ))}
    </div>
  );
}

function Toast() {
  const message = useStore(transcriptToastStore, (s) => s.message);
  return message ? (
    <div className="dc-toast" role="status">
      {message}
    </div>
  ) : null;
}

/**
 * The transcript. Reads the store from `TranscriptStoreProvider` (default: the live store) and `appearance.displayMode`
 * (unless `mode` is given) and renders bubbles, script lines or the big caption. All visual parameters come from
 * `--dc-*` variables / `data-dc-*` attributes, so changing them never re-renders the tree.
 */
export function TranscriptView({
  interactive = true,
  autoScroll = true,
  mode,
  sessionLanguage,
  emptyState,
}: TranscriptViewProps) {
  const store = useTranscriptStore();
  const { t } = useTranslation('live');
  const settingsMode = useSettings((s) => s.appearance.displayMode);
  const scrollPolicy = useSettings((s) => s.appearance.autoScroll);
  const effectiveMode = mode ?? settingsMode;
  const big = effectiveMode === 'big';
  const storeLanguage = useStore(store, (s) => s.session?.language);
  const language = sessionLanguage ?? storeLanguage;
  const decorations = bubbleDecorations.useItems();
  const entries = useTurnLayout(store);

  const labels = useMemo(
    () => ({ unknownSpeaker: t('speaker.unknown'), timeAt: t('timestamp.at'), soundPrefix: t('sound.prefix') }),
    [t],
  );
  const env = useMemo<TranscriptEnv>(
    () => ({ store, language, decorations, labels, interactive }),
    [store, language, decorations, labels, interactive],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const hintId = useId();

  const follow = useScrollFollow({ enabled: autoScroll && !big, mode: scrollPolicy, scrollerRef, contentRef, store });
  useZoomGestures(rootRef, interactive, big ? 'bigCaptionSize' : 'fontSize');

  const [menu, setMenu] = useState<BubbleMenuRequest | null>(null);
  useBubbleTrigger(rootRef, interactive && !big, setMenu);
  // keep long-press/keyboard menus attached to the right bubble only while that bubble exists
  useEffect(() => {
    if (menu && !store.getState().segments[menu.segmentId]) setMenu(null);
  }, [menu, store]);

  const empty = entries.length === 0;
  const showChip = autoScroll && !big && !follow.following && !empty;

  return (
    <TranscriptEnvContext.Provider value={env}>
      <div
        ref={rootRef}
        className="dc-transcript"
        data-mode={effectiveMode}
        data-live={autoScroll ? 'true' : 'false'}
        data-interactive={interactive ? 'true' : 'false'}
      >
        {big ? (
          empty ? null : <BigCaption />
        ) : (
          <div
            ref={scrollerRef}
            className="dc-transcript-scroll"
            data-dc-scroller=""
            role="log"
            aria-live="off"
            aria-label={t('transcript.label')}
            aria-describedby={interactive ? hintId : undefined}
            tabIndex={0}
          >
            <div ref={contentRef} className="dc-transcript-inner">
              <TranscriptList entries={entries} script={effectiveMode === 'script'} />
              <TypingIndicator />
            </div>
          </div>
        )}
        {interactive ? (
          <span id={hintId} className="dc-sr-only">
            {t('transcript.hint')}
          </span>
        ) : null}
        {empty && emptyState ? <div className="dc-transcript-empty">{emptyState}</div> : null}
        {showChip ? (
          <div className="dc-jump-wrap">
            <Button
              className="dc-jump"
              radius="xl"
              size="md"
              mih={44}
              leftSection={<IconArrowDown size={20} aria-hidden="true" />}
              onClick={follow.jump}
            >
              {follow.unread > 0 ? t('jump.new', { count: follow.unread }) : t('jump.live')}
            </Button>
          </div>
        ) : null}
        {autoScroll ? <LiveAnnouncer /> : null}
        <Toast />
        {interactive ? (
          <>
            <BubbleMenu request={menu} onClose={() => setMenu(null)} />
            <AssignSpeakerDialog />
          </>
        ) : null}
      </div>
    </TranscriptEnvContext.Provider>
  );
}

import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { Candidate, Participant, Segment } from '@dc/core';
import type { BubbleContext } from '../../ext/live';
import { ParticipantAvatar } from '../../components/participants/ParticipantAvatar';
import { showTranscriptToast } from '../../components/transcript';
import { useTranscriptEnv } from '../../components/transcript/context';
import { formatCandidates, isNeutral, runnerUp, segmentCertainty, topChoices, type NameOf } from './certaintyView';
import { reassignSegments } from './reassign';
import { getThresholds } from './settings';
import { useNameOf } from './useNameOf';
import './attribution.css';

const FALLBACK_COLOR = '#868e96';

/** The state shown on the bubble: `low`, or `uncertain`; an unattached uncertain bubble is presented as `low`. */
export function bubbleCertainty(segment: Segment): 'uncertain' | 'low' | undefined {
  const state = segmentCertainty(segment, getThresholds());
  if (state === 'confident') return undefined;
  return isNeutral(state, segment.speakerId) ? 'low' : 'uncertain';
}

function useParticipantOf(id: string): Participant | undefined {
  const { store } = useTranscriptEnv();
  return useStore(store, (s) => s.participants[id]);
}

function CandidateButton({
  candidate,
  kind,
  interactive,
  nameOf,
  onPick,
}: {
  candidate: Candidate;
  kind: 'runner-up' | 'choice';
  interactive: boolean;
  nameOf: NameOf;
  onPick(speakerId: string): void;
}) {
  const { t } = useTranslation('attribution');
  const participant = useParticipantOf(candidate.speakerId);
  const name = nameOf(candidate.speakerId);
  const content = (
    <>
      <ParticipantAvatar participant={{ name, color: participant?.color ?? FALLBACK_COLOR, ...(participant?.avatar ? { avatar: participant.avatar } : {}) }} size={20} />
      <span className="dc-attr-chip-name">{kind === 'runner-up' ? t('chip.runnerUp', { name }) : name}</span>
    </>
  );
  if (!interactive) {
    return (
      <span className="dc-attr-chip" data-kind={kind}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="dc-attr-chip dc-attr-chip-button"
      data-kind={kind}
      aria-label={kind === 'runner-up' ? t('chip.maybeAria', { name }) : t('chip.chooseAria', { name })}
      onClick={() => onPick(candidate.speakerId)}
    >
      {content}
    </button>
  );
}

/**
 * Bubble add-on for uncertain / low segments (§5.5): the runner-up chip ("Ben?") with one-tap swap on uncertain
 * bubbles, a grey "?" chip with the top-2 candidates on low ones. Interim segments and read-only transcripts get the
 * static, button-less variant (or nothing for interim uncertain ones).
 */
export function CertaintyChips({ segment }: BubbleContext) {
  const { t } = useTranslation('attribution');
  const { store, interactive } = useTranscriptEnv();
  const nameOf = useNameOf(store);
  const presented = bubbleCertainty(segment);
  if (!presented) return null;
  const canTap = interactive && segment.final;

  const pick = (speakerId: string) => {
    const ids = reassignSegments(store, segment.id, speakerId, 'this');
    if (ids.length > 0) showTranscriptToast(t('swap.done', { name: nameOf(speakerId) }));
  };

  if (presented === 'uncertain') {
    const ru = runnerUp(segment);
    if (!ru || !segment.final) return null;
    return (
      <span className="dc-attr-chips" data-state="uncertain">
        <CandidateButton candidate={ru} kind="runner-up" interactive={canTap} nameOf={nameOf} onPick={pick} />
      </span>
    );
  }

  const choices = topChoices(segment, 2);
  return (
    <span className="dc-attr-chips" data-state="low" role="group" aria-label={t('chip.lowGroup')}>
      <span className="dc-attr-unknown">
        <span aria-hidden="true">?</span>
        <span className="dc-sr-only">{t('chip.lowUnknown')}</span>
      </span>
      {segment.final
        ? choices.map((c) => <CandidateButton key={c.speakerId} candidate={c} kind="choice" interactive={canTap} nameOf={nameOf} onPick={pick} />)
        : null}
    </span>
  );
}

/** Overlay mode (§5.5): `Anna 0.82 · Ben 0.15 · new 0.03` under the text of every bubble. */
export function OverlayLine({ segment }: BubbleContext) {
  const { store } = useTranscriptEnv();
  const nameOf = useNameOf(store);
  const { t } = useTranslation('attribution');
  return (
    <div className="dc-attr-overlay">
      <span className="dc-sr-only">{t('overlay.prefix')} </span>
      {formatCandidates(segment.candidates, nameOf)}
    </div>
  );
}

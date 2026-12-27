import { Button } from '@mantine/core';
import { IconInfoCircle, IconMicrophone, IconCheck } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { transcriptStore } from '@dc/store';
import { ParticipantAvatar } from '../../components/participants/ParticipantAvatar';
import { speakerColors } from '../../components/transcript/speakerStyle';
import { getSpeakerRuntime, useSpeakerState } from '../speakers/api';
import { formatWho, suggestionView, type SuggestionAction } from './suggestion';
import { useNameOf } from './useNameOf';
import './attribution.css';

const ANSWER: Record<SuggestionAction, 'now' | 'later' | 'dismissed' | 'notThisSession'> = {
  now: 'now',
  ok: 'dismissed',
  later: 'later',
  notThisSession: 'notThisSession',
};

/** Non-modal re-training suggestion (§5.6): per trigger and cause, with Now / Later / Not this session. */
export function RetrainBanner() {
  const { t, i18n } = useTranslation('attribution');
  const suggestion = useSpeakerState((s) => s.suggestion);
  const nameOf = useNameOf();
  if (!suggestion) return null;

  const view = suggestionView(suggestion);
  const names = suggestion.speakerIds.map(nameOf);
  const who = formatWho(names, i18n.language);
  const withNames = names.length > 0;
  const sentences: string[] = [];
  if (view.environment) sentences.push(t(`retrain.env.${view.environment}`));
  if (view.question) sentences.push(withNames ? t(`retrain.question.${view.question}`, { who }) : t(`retrain.questionAll.${view.question}`));
  if (view.qr) sentences.push(withNames ? t('retrain.qr', { who }) : t('retrain.qrAll'));

  return (
    <div className="dc-banner dc-attr-banner" data-tone="info" role="status" aria-live="polite" data-testid="retrain-banner">
      <span className="dc-banner-icon" aria-hidden="true">
        <IconInfoCircle size={22} />
      </span>
      <div className="dc-banner-body">{sentences.join(' ')}</div>
      <div className="dc-attr-actions">
        {view.actions.map((action) => (
          <Button
            key={action}
            size="sm"
            mih={44}
            variant={action === 'now' && !view.nowIsFallback ? 'filled' : 'default'}
            onClick={() => getSpeakerRuntime()?.answerSuggestion(ANSWER[action])}
          >
            {action === 'now' && view.nowIsFallback ? t('retrain.actions.anyway') : t(`retrain.actions.${action}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** In-session quick round (§5.6): whose turn it is, progress to the target, queue, skip / cancel. Captions keep running. */
export function QuickRoundBanner() {
  const { t } = useTranslation('attribution');
  const round = useSpeakerState((s) => s.quickRound);
  const participants = useStore(transcriptStore, (s) => s.participants);
  const nameOf = useNameOf();
  if (!round.active) return null;

  const current = round.current ?? round.queue[0];
  const waiting = round.queue.filter((id) => id !== current);
  const person = current ? participants[current] : undefined;
  const name = current ? nameOf(current) : '';
  const colors = speakerColors(person?.color);
  const collected = Math.min(round.collectedMs, round.targetMs);
  const targetS = Math.round(round.targetMs / 1000);
  const collectedS = (collected / 1000).toFixed(1);

  const skip = () => {
    const rt = getSpeakerRuntime();
    if (!rt) return;
    rt.cancelQuickRound();
    if (waiting.length > 0) rt.startQuickRound(waiting);
  };

  return (
    <div className="dc-banner dc-attr-banner dc-attr-round" data-tone="info" data-testid="quick-round-banner">
      <span className="dc-banner-icon" aria-hidden="true">
        <IconMicrophone size={22} />
      </span>
      <div className="dc-banner-body">
        <div role="status" aria-live="polite" className="dc-attr-round-now">
          {current ? (
            <>
              <span className="dc-attr-person" style={{ background: colors.bg, color: colors.fg }}>
                <ParticipantAvatar participant={{ name, color: person?.color ?? '#868e96', ...(person?.avatar ? { avatar: person.avatar } : {}) }} size={28} />
                <strong>{name}</strong>
              </span>{' '}
              <span>{t('round.prompt', { name })}</span>
            </>
          ) : (
            <span>{t('round.wait')}</span>
          )}
        </div>
        <div
          className="dc-attr-progress"
          role="progressbar"
          aria-label={t('round.progressAria', { name })}
          aria-valuemin={0}
          aria-valuemax={round.targetMs}
          aria-valuenow={collected}
          aria-valuetext={t('round.progress', { collected: collectedS, target: targetS })}
        >
          <div className="dc-attr-progress-fill" style={{ width: `${round.targetMs > 0 ? (collected / round.targetMs) * 100 : 0}%` }} />
        </div>
        <div className="dc-attr-round-meta" aria-hidden="true">
          {t('round.progress', { collected: collectedS, target: targetS })}
        </div>
        {waiting.length > 0 || round.done.length > 0 ? (
          <ul className="dc-attr-queue" aria-label={t('round.queue')}>
            {round.done.map((id) => (
              <li key={`done-${id}`} className="dc-attr-queue-chip" data-done="true">
                <IconCheck size={14} aria-hidden="true" /> {nameOf(id)}
                <span className="dc-sr-only"> ({t('round.done')})</span>
              </li>
            ))}
            {waiting.map((id) => (
              <li key={id} className="dc-attr-queue-chip">
                {nameOf(id)}
                <span className="dc-sr-only"> ({t('round.waiting')})</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="dc-attr-actions">
        {waiting.length > 0 ? (
          <Button size="sm" mih={44} variant="default" onClick={skip}>
            {t('round.skip')}
          </Button>
        ) : null}
        <Button size="sm" mih={44} variant="default" onClick={() => getSpeakerRuntime()?.cancelQuickRound()}>
          {t('round.cancel')}
        </Button>
      </div>
    </div>
  );
}

import { Badge, Button, Group, Loader, Paper, Progress, RingProgress, SegmentedControl, Stack, Switch, Text, Title } from '@mantine/core';
import { IconArrowRight, IconCheck, IconPlayerSkipForward, IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { ParticipantAvatar } from '../../components/participants/ParticipantAvatar';
import { useRoster } from '../../state/hooks';
import { ErrorNotice } from './ErrorNotice';
import { enrollStore, useEnroll } from './enrollStore';
import { currentId, position } from './flow';
import { LevelMeter } from './LevelMeter';
import { qualityView } from './quality';
import { pickSentence, type SentenceLanguage } from './sentences';
import { useRoundRecorder } from './useRoundRecorder';

function ModelsPanel() {
  const { t } = useTranslation('enrollment');
  const progress = useEnroll((s) => s.models.progress);
  const percent = Math.round(progress * 100);
  return (
    <Paper withBorder radius="md" p="md">
      <Stack gap="sm">
        <Group gap="xs" wrap="nowrap">
          <Loader size="sm" aria-hidden />
          <Text fw={600}>{t('round.models.title')}</Text>
        </Group>
        <Progress value={percent} size="lg" aria-label={t('round.models.progressLabel', { percent })} />
        <Text size="sm" role="status">
          {t('round.models.downloading', { percent })}
        </Text>
        <Text size="sm" c="dimmed">
          {t('round.models.note')}
        </Text>
      </Stack>
    </Paper>
  );
}

function Ring({ fraction, seconds, target }: { fraction: number; seconds: number; target: number }) {
  const { t } = useTranslation('enrollment');
  const done = fraction >= 1;
  return (
    <div
      className="dc-enroll-ring"
      role="progressbar"
      aria-label={t('round.progressLabel')}
      aria-valuemin={0}
      aria-valuemax={target}
      aria-valuenow={seconds}
      aria-valuetext={t('round.progressText', { seconds, target })}
    >
      <RingProgress
        size={96}
        thickness={10}
        roundCaps
        sections={[{ value: fraction * 100, color: done ? 'green' : 'blue' }]}
      />
      <span className="dc-enroll-ring__label" aria-hidden>
        {done ? <IconCheck size={28} /> : t('round.progressText', { seconds, target })}
      </span>
    </div>
  );
}

/** The recording round: one card per person, the current one highlighted, with the sentence, level meter and quality feedback. */
export function RoundStep() {
  const { t } = useTranslation('enrollment');
  const { restart } = useRoundRecorder();
  const flow = useEnroll((s) => s.flow);
  const language = useEnroll((s) => s.language);
  const talkFreely = useEnroll((s) => s.talkFreely);
  const models = useEnroll((s) => s.models.status);
  const mic = useEnroll((s) => s.mic);
  const quality = useEnroll((s) => s.quality);
  const error = useEnroll((s) => s.error);
  const participants = useRoster((s) => s.participants);

  const id = currentId(flow);
  const person = participants.find((p) => p.id === id);
  const take = id ? flow.takes[id] : undefined;
  if (!id || !person || !take) return null;

  const { index, total } = position(flow);
  const view = qualityView(quality);
  const last = index === total;
  const ready = models === 'ready' && mic === 'on';
  const sentence = pickSentence(language, index - 1, take.attempt).text;

  return (
    <Stack gap="lg">
      <ol className="dc-enroll-queue" aria-label={t('round.queueLabel')}>
        {flow.queue.map((qid, i) => {
          const p = participants.find((x) => x.id === qid);
          if (!p) return null;
          const finished = i < flow.current || flow.status[qid] === 'skipped';
          return (
            <li key={qid} className="dc-enroll-queue__item" aria-current={qid === id ? 'step' : undefined}>
              <ParticipantAvatar participant={p} size={32} />
              <span>{p.name}</span>
              {finished && <IconCheck size={16} aria-label={t('round.personDone')} />}
            </li>
          );
        })}
      </ol>

      {error && <ErrorNotice error={error} onRetry={restart} />}
      {!error && models !== 'ready' && <ModelsPanel />}
      {!error && models === 'ready' && mic === 'starting' && (
        <Group gap="xs" role="status">
          <Loader size="sm" aria-hidden />
          <Text>{t('round.micStarting')}</Text>
        </Group>
      )}

      {ready && (
        <Stack gap="md" className="dc-enroll-stage">
          <Stack gap={2}>
            <Text size="sm" c="dimmed">
              {t('round.progress', { index, total })}
            </Text>
            <Title order={2} size="h3">
              {t('round.turn', { name: person.name })}
            </Title>
          </Stack>

          <Group justify="space-between" align="flex-end" gap="md">
            {!talkFreely && (
              <div>
                <Text component="span" size="sm" fw={500} id="dc-enroll-lang">
                  {t('round.language')}
                </Text>
                <SegmentedControl
                  mt={4}
                  size="md"
                  aria-labelledby="dc-enroll-lang"
                  value={language}
                  onChange={(v) => enrollStore.getState().setLanguage(v as SentenceLanguage)}
                  data={[
                    { value: 'de', label: t('round.languages.de') },
                    { value: 'en', label: t('round.languages.en') },
                  ]}
                />
              </div>
            )}
            <Switch
              size="md"
              label={t('round.talkFreely')}
              checked={talkFreely}
              onChange={(e) => enrollStore.getState().setTalkFreely(e.currentTarget.checked)}
            />
          </Group>

          {talkFreely ? (
            <Text size="lg">{t('round.freeHint')}</Text>
          ) : (
            <Stack gap={4}>
              <Text size="sm" c="dimmed">
                {t('round.readAloud')}
              </Text>
              <p className="dc-enroll-sentence" lang={language}>
                {sentence}
              </p>
            </Stack>
          )}

          <Group gap="lg" wrap="nowrap" align="center">
            <Ring fraction={view.fraction} seconds={view.seconds} target={view.targetSeconds} />
            <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
              <LevelMeter />
              <Group gap="xs" role="status" aria-live="polite" aria-atomic="true">
                <Badge
                  size="lg"
                  color={view.color}
                  autoContrast
                  variant={view.state === 'ok' || view.state === 'done' ? 'light' : 'filled'}
                  style={{ textTransform: 'none' }}
                >
                  {t(`quality.state.${view.state}`)}
                </Badge>
                {view.clipping && (
                  <Badge size="lg" color="red" variant="light" style={{ textTransform: 'none' }}>
                    {t('quality.clipping')}
                  </Badge>
                )}
              </Group>
            </Stack>
          </Group>

          <Group gap="xs">
            <Button
              size="lg"
              mih={56}
              flex={1}
              disabled={!take.done}
              rightSection={<IconArrowRight size={20} aria-hidden />}
              onClick={() => void enrollStore.getState().next()}
            >
              {last ? t('round.finish') : t('round.next')}
            </Button>
            <Button
              variant="default"
              size="lg"
              mih={56}
              leftSection={<IconRefresh size={20} aria-hidden />}
              onClick={() => enrollStore.getState().retry()}
            >
              {t('round.retry')}
            </Button>
          </Group>
        </Stack>
      )}

      <Button
        variant="subtle"
        color="gray"
        size="md"
        mih={44}
        leftSection={<IconPlayerSkipForward size={18} aria-hidden />}
        onClick={() => void enrollStore.getState().skip()}
      >
        {t('round.skip', { name: person.name })}
      </Button>
    </Stack>
  );
}

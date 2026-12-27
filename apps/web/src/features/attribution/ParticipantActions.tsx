import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { IconArrowsSplit } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { Participant } from '@dc/core';
import { transcriptStore } from '@dc/store';
import { showTranscriptToast } from '../../components/transcript';
import { formatTimestamp } from '../../components/transcript/format';
import { getSpeakerRuntime, useSpeakerState } from '../speakers/api';
import { isAutoClusterName } from './certaintyView';
import { CONFUSABLE_COS } from './constants';
import { similarTo } from './heat';
import { useNameOf } from './useNameOf';

const LIST_LIMIT = 15;
const DEFAULT_SELECTED = 3;

type Row = { id: string; t0: number; text: string };

/** Finished segments of `participantId`, newest first (what "Split off…" lets the user pick from). */
function recentSegments(participantId: string): Row[] {
  const s = transcriptStore.getState();
  const rows: Row[] = [];
  for (let i = s.timeline.length - 1; i >= 0 && rows.length < LIST_LIMIT; i--) {
    const ref = s.timeline[i]!;
    const seg = ref.kind === 'segment' ? s.segments[ref.id] : undefined;
    if (seg && seg.final && seg.speakerId === participantId && seg.text.trim() !== '') rows.push({ id: seg.id, t0: seg.t0, text: seg.text });
  }
  return rows;
}

function SplitDialog({ participant, opened, onClose }: { participant: Participant; opened: boolean; onClose(): void }) {
  const { t } = useTranslation('attribution');
  // snapshot when the dialog opens: the list must not shift under the user's fingers while captions keep arriving
  const rows = useMemo(() => (opened ? recentSegments(participant.id) : []), [opened, participant.id]);
  const [picked, setPicked] = useState<string[] | undefined>();
  const selected = picked ?? rows.slice(0, DEFAULT_SELECTED).map((r) => r.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const close = () => {
    setPicked(undefined);
    setError(undefined);
    onClose();
  };

  const confirm = async () => {
    const runtime = getSpeakerRuntime();
    if (!runtime || selected.length === 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await runtime.split(participant.id, selected);
      if (created === undefined) {
        setError(t('split.failed'));
        return;
      }
      showTranscriptToast(t('split.done', { count: selected.length }));
      close();
    } catch (e) {
      setError(t('split.error', { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={close} title={t('split.title', { name: participant.name })} centered size="md" trapFocus returnFocus>
      <Stack gap="sm">
        <Text size="sm">{t('split.hint', { name: participant.name })}</Text>
        {rows.length === 0 ? (
          <Text size="sm" role="status">
            {t('split.empty')}
          </Text>
        ) : (
          <Checkbox.Group value={selected} onChange={setPicked} label={t('split.list')}>
            <Stack gap={4} mt="xs">
              {rows.map((r) => (
                <Checkbox
                  key={r.id}
                  value={r.id}
                  label={
                    <>
                      <span className="dc-attr-split-time">{formatTimestamp(r.t0)}</span> {r.text}
                    </>
                  }
                  styles={{ root: { minHeight: 44, display: 'flex', alignItems: 'center' }, label: { overflowWrap: 'anywhere' } }}
                />
              ))}
            </Stack>
          </Checkbox.Group>
        )}
        {error ? (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" mih={44} onClick={close}>
            {t('split.cancel')}
          </Button>
          <Button mih={44} loading={busy} disabled={selected.length === 0} onClick={() => void confirm()}>
            {t('split.confirm', { count: selected.length })}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/**
 * Extra controls of a participant card (§5.4 merge/split): "Split off…" while a speaker runtime runs, a hint for
 * unnamed cluster speakers ("Speaker 3") and a chip for confusable pairs ("sounds similar to Ben").
 */
export function ParticipantSpeakerActions({ participant }: { participant: Participant }) {
  const { t } = useTranslation('attribution');
  const sessionId = useSpeakerState((s) => s.sessionId);
  const speakers = useSpeakerState((s) => s.speakers);
  const rev = useSpeakerState((s) => s.rev);
  const nameOf = useNameOf();
  const [open, setOpen] = useState(false);

  const runtime = sessionId ? getSpeakerRuntime() : undefined;
  const info = speakers.find((s) => s.id === participant.id);
  const similar = useMemo(() => {
    if (!runtime || !info) return [];
    const snapshot = runtime.fusion.debugSnapshot();
    return similarTo(participant.id, snapshot.centroidCos, snapshot.speakers.map((s) => s.id), CONFUSABLE_COS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, info !== undefined, participant.id, rev]);

  if (!runtime) return null;
  const unnamed = info?.kind === 'cluster' && isAutoClusterName(participant.name, info.ordinal);

  return (
    <>
      <Button
        variant="default"
        size="md"
        mih={44}
        leftSection={<IconArrowsSplit size={18} aria-hidden="true" />}
        aria-haspopup="dialog"
        aria-label={t('split.openAria', { name: participant.name })}
        onClick={() => setOpen(true)}
      >
        {t('split.open')}
      </Button>
      {unnamed ? (
        <Badge variant="light" color="yellow" size="lg" tt="none" style={{ minHeight: 28 }}>
          {t('hint.unnamed')}
        </Badge>
      ) : null}
      {similar.map((s) => (
        <Badge key={s.id} variant="light" color="gray" size="lg" tt="none" style={{ minHeight: 28 }}>
          {t('hint.similar', { name: nameOf(s.id) })}
        </Badge>
      ))}
      <SplitDialog participant={participant} opened={open} onClose={() => setOpen(false)} />
    </>
  );
}

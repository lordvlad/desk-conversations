import { Button, Modal, Stack, Text } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { selectParticipants } from '@dc/store';
import { assignDialogStore, closeAssignSpeakerDialog, showTranscriptToast } from './feedback';
import { useTranscriptEnv } from './context';
import { speakerColors } from './speakerStyle';

/**
 * "Assign to speaker…" for a single segment (§5.4). Applies a manual attribution (p1 = 1, margin = 1, one candidate)
 * so later phases treat it as ground truth.
 */
export function AssignSpeakerDialog() {
  const { store } = useTranscriptEnv();
  const { t } = useTranslation('live');
  const id = useStore(assignDialogStore, (s) => s.segmentId);
  const segment = useStore(store, (s) => (id ? s.segments[id] : undefined));
  const participants = useStore(store, selectParticipants);

  const assign = (speakerId: string | undefined, name: string) => {
    if (!segment) return;
    store.getState().reattribute(
      [segment.id],
      speakerId,
      'manual',
      speakerId
        ? { candidates: [{ speakerId, p: 1, evidence: { windows: 0 } }], p1: 1, margin: 1 }
        : { candidates: [], p1: 1, margin: 1 },
    );
    closeAssignSpeakerDialog();
    showTranscriptToast(t('assign.done', { name }));
  };

  return (
    <Modal opened={segment !== undefined} onClose={closeAssignSpeakerDialog} title={t('assign.title')} centered size="sm" trapFocus returnFocus>
      <Stack gap="xs">
        <Text size="sm" c="dimmed" lineClamp={2}>
          {segment?.text}
        </Text>
        {participants.map((p, i) => {
          const current = segment?.speakerId === p.id;
          return (
            <Button
              key={p.id}
              variant={current ? 'light' : 'default'}
              fullWidth
              justify="flex-start"
              mih={48}
              aria-current={current ? 'true' : undefined}
              data-autofocus={current || (i === 0 && segment?.speakerId === undefined) ? true : undefined}
              leftSection={<span className="dc-dot" style={{ background: speakerColors(p.color).bg }} aria-hidden="true" />}
              rightSection={current ? <IconCheck size={18} aria-hidden="true" /> : undefined}
              onClick={() => assign(p.id, p.name)}
            >
              {p.name}
            </Button>
          );
        })}
        <Button
          variant={segment?.speakerId === undefined ? 'light' : 'default'}
          fullWidth
          justify="flex-start"
          mih={48}
          aria-current={segment?.speakerId === undefined ? 'true' : undefined}
          leftSection={<span className="dc-dot dc-dot-unknown" aria-hidden="true" />}
          rightSection={segment?.speakerId === undefined ? <IconCheck size={18} aria-hidden="true" /> : undefined}
          onClick={() => assign(undefined, t('speaker.unknown'))}
        >
          {t('speaker.unknown')}
        </Button>
      </Stack>
    </Modal>
  );
}

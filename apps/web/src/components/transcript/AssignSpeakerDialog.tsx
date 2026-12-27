import { useEffect, useState } from 'react';
import { Button, Modal, SegmentedControl, Stack, Text } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { selectParticipants } from '@dc/store';
import { reassignSegments } from '../../features/attribution/reassign';
import type { ReassignScope } from '../../features/speakers/api';
import { assignDialogStore, closeAssignSpeakerDialog, showTranscriptToast } from './feedback';
import { useTranscriptEnv } from './context';
import { speakerColors } from './speakerStyle';

/**
 * "Assign to speaker…" (§5.4). Applies a manual attribution (p1 = 1, margin = 1) so later phases treat it as ground
 * truth. The scope defaults to "this and following until the speaker changes"; with a speaker runtime the correction
 * is routed through it (it teaches the fusion engine), otherwise the transcript is patched directly.
 */
export function AssignSpeakerDialog() {
  const { store } = useTranscriptEnv();
  const { t } = useTranslation(['live', 'attribution']);
  const id = useStore(assignDialogStore, (s) => s.segmentId);
  const segment = useStore(store, (s) => (id ? s.segments[id] : undefined));
  const participants = useStore(store, selectParticipants);
  const [scope, setScope] = useState<ReassignScope>('following');
  // every opening starts with the default scope
  useEffect(() => setScope('following'), [id]);

  const assign = (speakerId: string | undefined, name: string) => {
    if (!segment) return;
    const ids = reassignSegments(store, segment.id, speakerId, scope);
    closeAssignSpeakerDialog();
    showTranscriptToast(ids.length > 1 ? t('attribution:assign.doneMany', { count: ids.length, name }) : t('live:assign.done', { name }));
  };

  return (
    <Modal opened={segment !== undefined} onClose={closeAssignSpeakerDialog} title={t('assign.title')} centered size="sm" trapFocus returnFocus>
      <Stack gap="xs">
        <Text size="sm" c="dimmed" lineClamp={2}>
          {segment?.text}
        </Text>
        <SegmentedControl
          fullWidth
          orientation="vertical"
          size="md"
          value={scope}
          onChange={(v) => setScope(v as ReassignScope)}
          aria-label={t('attribution:assign.scope.label')}
          data={[
            { value: 'following', label: t('attribution:assign.scope.following') },
            { value: 'this', label: t('attribution:assign.scope.this') },
          ]}
        />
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

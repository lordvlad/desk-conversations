import { Alert, Button, Loader, Stack, Text } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { newId, type Participant } from '@dc/core';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ParticipantCard } from '../../components/participants/ParticipantCard';
import {
  applyMe,
  canDeleteParticipant,
  lastSegments,
  mergeTargets,
  nextPaletteColor,
  recentSpeakerCounts,
} from '../../components/participants/rules';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { ScreenShell } from '../../lib/ScreenShell';
import { useRoster, useSessionStatus, useTranscript } from '../../state/hooks';
import { rosterStore } from '../../state/roster';

type Pending = { kind: 'delete'; participant: Participant } | { kind: 'merge'; from: Participant; into: Participant };

/** Roster editor: works before and during a session (edits flow into the live transcript through the roster store). */
export function ParticipantsScreen() {
  const { t } = useTranslation('participants');
  const loaded = useRoster((s) => s.loaded);
  const participants = useRoster((s) => s.participants);
  const phase = useSessionStatus((s) => s.phase);
  const live = phase === 'live' || phase === 'paused' || phase === 'starting';
  // a string keeps the selector result stable between unrelated transcript updates
  const recentKey = useTranscript((s) => (live ? JSON.stringify(recentSpeakerCounts(lastSegments(s), 30)) : '{}'));
  const recent = JSON.parse(recentKey) as Record<string, number>;

  const [pending, setPending] = useState<Pending>();
  // keep the texts while the dialog fades out
  const lastPending = useRef<Pending | undefined>(undefined);
  if (pending) lastPending.current = pending;
  const shown = pending ?? lastPending.current;
  const [justAdded, setJustAdded] = useState<string>();
  const [error, setError] = useState<string>();

  const run = async (action: () => Promise<void>) => {
    try {
      setError(undefined);
      await action();
    } catch (e) {
      setError(t('saveFailed', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  const update = (p: Participant) => void run(() => rosterStore.getState().upsert(p));

  const setMe = (id: string, isMe: boolean) =>
    void run(async () => {
      for (const changed of applyMe(rosterStore.getState().participants, id, isMe)) {
        await rosterStore.getState().upsert(changed);
      }
    });

  const add = () =>
    void run(async () => {
      const list = rosterStore.getState().participants;
      const person: Participant = {
        id: newId('p_'),
        name: t('newName', { n: list.length + 1 }),
        color: nextPaletteColor(list),
        side: 'left',
        isMe: false,
        aliases: [],
      };
      setJustAdded(person.id);
      await rosterStore.getState().upsert(person);
    });

  const confirm = async () => {
    const action = pending;
    if (!action) return;
    await run(async () => {
      if (action.kind === 'delete') {
        if (canDeleteParticipant(rosterStore.getState().participants, action.participant.id)) {
          await rosterStore.getState().remove(action.participant.id);
        }
      } else {
        await rosterStore.getState().merge(action.from.id, action.into.id);
      }
    });
    setPending(undefined);
  };

  return (
    <ScreenShell title={t('title')} backTo={live ? '/live' : '/'} backLabel={live ? t('backToLive') : undefined}>
      <Stack gap="md">
        <Text c="dimmed">{live ? t('liveHint') : t('intro')}</Text>
        {error && (
          <Alert color="red" role="alert" withCloseButton onClose={() => setError(undefined)} closeButtonLabel={t('closeError')}>
            {error}
          </Alert>
        )}
        {!loaded ? (
          <Loader size="md" aria-label={t('loading')} m="xl" mx="auto" />
        ) : (
          <>
            <ul className="dc-people-list">
              {participants.map((p) => (
                <ParticipantCard
                  key={p.id}
                  participant={p}
                  mergeTargets={mergeTargets(participants, p.id)}
                  canDelete={canDeleteParticipant(participants, p.id)}
                  recentCount={recent[p.id] ?? 0}
                  autoFocus={justAdded === p.id}
                  onChange={update}
                  onMeChange={(isMe) => setMe(p.id, isMe)}
                  onRequestMerge={(into) => setPending({ kind: 'merge', from: p, into })}
                  onRequestDelete={() => setPending({ kind: 'delete', participant: p })}
                />
              ))}
            </ul>
            {participants.length === 1 && (
              <Text size="sm" c="dimmed">
                {t('lastOne')}
              </Text>
            )}
            <Button size="lg" mih={56} variant="light" leftSection={<IconPlus size={20} aria-hidden />} onClick={add}>
              {t('add')}
            </Button>
          </>
        )}
      </Stack>

      <ConfirmDialog
        opened={pending?.kind === 'delete'}
        title={t('confirm.deleteTitle', { name: shown?.kind === 'delete' ? shown.participant.name : '' })}
        confirmLabel={t('actions.delete')}
        onConfirm={confirm}
        onClose={() => setPending(undefined)}
      >
        {t('confirm.deleteText', { name: shown?.kind === 'delete' ? shown.participant.name : '' })}
      </ConfirmDialog>
      <ConfirmDialog
        opened={pending?.kind === 'merge'}
        title={shown?.kind === 'merge' ? t('confirm.mergeTitle', { from: shown.from.name, into: shown.into.name }) : ''}
        confirmLabel={t('actions.mergeConfirm')}
        confirmColor="blue"
        onConfirm={confirm}
        onClose={() => setPending(undefined)}
      >
        {shown?.kind === 'merge' ? t('confirm.mergeText', { from: shown.from.name, into: shown.into.name }) : ''}
      </ConfirmDialog>
    </ScreenShell>
  );
}

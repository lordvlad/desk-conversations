import { Button } from '@mantine/core';
import { IconMicrophone, IconTrash } from '@tabler/icons-react';
import type { Participant } from '@dc/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { navigate } from '../../ext';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { deleteParticipantVoice } from './voices';

/**
 * Extra controls in a participant card (the card itself already shows the "Voice enrolled" badge):
 * enroll / re-record this person's voice (→ `/enroll?ids=<id>`) and delete the stored voiceprint.
 */
export function ParticipantVoiceActions({ participant }: { participant: Participant }) {
  const { t } = useTranslation('enrollment');
  const [confirming, setConfirming] = useState(false);
  const enrolled = participant.profileId !== undefined;

  return (
    <>
      <Button
        variant="default"
        size="md"
        mih={44}
        leftSection={<IconMicrophone size={18} aria-hidden />}
        aria-label={t(enrolled ? 'participant.rerecordAria' : 'participant.enrollAria', { name: participant.name })}
        onClick={() => navigate(`/enroll?ids=${encodeURIComponent(participant.id)}&from=participants`)}
      >
        {t(enrolled ? 'participant.rerecord' : 'participant.enroll')}
      </Button>
      {enrolled && (
        <>
          <Button
            variant="subtle"
            color="red"
            size="md"
            mih={44}
            leftSection={<IconTrash size={18} aria-hidden />}
            aria-label={t('participant.deleteAria', { name: participant.name })}
            onClick={() => setConfirming(true)}
          >
            {t('participant.delete')}
          </Button>
          <ConfirmDialog
            opened={confirming}
            title={t('participant.confirmTitle', { name: participant.name })}
            confirmLabel={t('participant.confirmDelete')}
            onConfirm={async () => {
              await deleteParticipantVoice(participant);
              setConfirming(false);
            }}
            onClose={() => setConfirming(false)}
          >
            {t('participant.confirmText', { name: participant.name })}
          </ConfirmDialog>
        </>
      )}
    </>
  );
}

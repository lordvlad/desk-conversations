import { Alert, Button, Loader, Stack, Text } from '@mantine/core';
import { IconPlayerPlay } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteProps } from '../../ext';
import { ScreenShell } from '../../lib/ScreenShell';
import { useRoster, useSessionStatus } from '../../state/hooks';
import { ConsentStep } from './ConsentStep';
import { enrollStore, useEnroll } from './enrollStore';
import { backTarget, parseIds } from './people';
import { PeopleStep } from './PeopleStep';
import { RoundStep } from './RoundStep';
import { ProcessingStep, SummaryStep } from './SummaryStep';
import './enroll.css';

/** A conversation owns the microphone and the analysis workers; enrolling is only possible between conversations. */
const SESSION_BUSY = new Set(['starting', 'live', 'paused', 'stopping']);

/** `/enroll` — "Who's here?" (§5.3): consent → choose people → record each person → summary. */
export function EnrollScreen({ query }: RouteProps) {
  const { t } = useTranslation('enrollment');
  const phase = useSessionStatus((s) => s.phase);
  const rosterLoaded = useRoster((s) => s.loaded);
  const step = useEnroll((s) => s.flow.step);
  const [started, setStarted] = useState(false);
  const idsKey = query.get('ids') ?? '';
  const backTo = backTarget(query.get('from'));
  const busy = SESSION_BUSY.has(phase);

  useEffect(() => {
    if (busy || !rosterLoaded) return;
    enrollStore.getState().begin({ ids: parseIds(idsKey) });
    setStarted(true);
    return () => {
      // leaving (or a session starting) drops every in-memory embedding; unmounting the steps stops the microphone
      setStarted(false);
      enrollStore.getState().reset();
    };
  }, [busy, rosterLoaded, idsKey]);

  return (
    <ScreenShell title={t('title')} backTo={busy ? '/live' : backTo} backLabel={busy ? t('blocked.back') : undefined}>
      {busy ? (
        <Alert color="yellow" title={t('blocked.title')} role="status">
          <Stack gap="sm" align="flex-start">
            <Text size="sm">{t('blocked.text')}</Text>
            <Button component="a" href="#/live" variant="default" size="md" mih={44} leftSection={<IconPlayerPlay size={18} aria-hidden />}>
              {t('blocked.back')}
            </Button>
          </Stack>
        </Alert>
      ) : !started ? (
        <Loader size="md" aria-label={t('loading')} m="xl" mx="auto" />
      ) : (
        <>
          {step === 'consent' && <ConsentStep backTo={backTo} />}
          {step === 'people' && <PeopleStep backTo={backTo} />}
          {step === 'round' && <RoundStep />}
          {step === 'processing' && <ProcessingStep backTo={backTo} />}
          {step === 'summary' && <SummaryStep backTo={backTo} />}
        </>
      )}
    </ScreenShell>
  );
}

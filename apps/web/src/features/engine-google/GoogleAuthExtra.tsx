import { Alert, Button, Code, CopyButton, Group, Stack, Text } from '@mantine/core';
import { IconBrandGoogle, IconInfoCircle, IconLogout } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { useTranslation } from 'react-i18next';
import { getRelayUrl, type SttEngine } from '@dc/engines';
import { getRuntimeEnv } from '@dc/core';
import { useSettings } from '../../state/hooks';
import { googleAuthStore, popupFlowAvailable, redirectUri, signInWithGoogle, signOutGoogle } from './auth';

/** Minutes until `expiresAt`, re-evaluated every 30 s. */
function useMinutesLeft(expiresAt: number | undefined): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return expiresAt === undefined ? undefined : Math.max(0, Math.round((expiresAt - now) / 60_000));
}

export function GoogleAuthExtra({ engine: _engine }: { engine: SttEngine }) {
  const { t } = useTranslation('cloud');
  const token = useStore(googleAuthStore, (s) => s.token);
  const error = useStore(googleAuthStore, (s) => s.error);
  const busy = useStore(googleAuthStore, (s) => s.busy);
  const clientId = useSettings((s) => (typeof s.engineConfigs.google?.clientId === 'string' ? s.engineConfigs.google.clientId.trim() : ''));
  const relay = useSettings((s) => (typeof s.extras['relay.url'] === 'string' ? (s.extras['relay.url'] as string) : ''));
  const minutes = useMinutesLeft(token?.expiresAt);
  const signedIn = token !== undefined && (minutes ?? 0) > 0;
  const needsRelay = !getRuntimeEnv().extra.nativeGoogleStt && !(relay !== '' && getRelayUrl());

  return (
    <Stack gap="sm" aria-label={t('google.title')} component="section">
      <Text fw={600}>{t('google.title')}</Text>
      {needsRelay && (
        <Alert color="orange" variant="light" icon={<IconInfoCircle aria-hidden="true" />} p="xs">
          <Text size="sm">{t('google.needsRelay')}</Text>
        </Alert>
      )}
      <Text size="sm" c="dimmed">
        {t(popupFlowAvailable() ? 'google.setupPopup' : 'google.setupRedirect', { clientId: clientId || '…' })}
      </Text>
      <Group gap="xs" wrap="nowrap" align="center">
        <Text size="sm">{t('google.redirectUri')}</Text>
        <Code style={{ overflowWrap: 'anywhere' }}>{redirectUri()}</Code>
        <CopyButton value={redirectUri()}>
          {({ copied, copy }) => (
            <Button size="xs" variant="default" onClick={copy} aria-live="polite">
              {copied ? t('copied') : t('copy')}
            </Button>
          )}
        </CopyButton>
      </Group>
      {error && (
        <Alert color="red" variant="light" p="xs" role="alert">
          <Text size="sm">{t(`google.errors.${error}`, { defaultValue: t('google.errors.failed') })}</Text>
        </Alert>
      )}
      <Group gap="sm">
        {signedIn ? (
          <>
            <Text size="sm" role="status">
              {t('google.signedIn', { minutes })}
            </Text>
            <Button variant="default" mih={44} leftSection={<IconLogout size={18} aria-hidden="true" />} onClick={() => void signOutGoogle()}>
              {t('google.signOut')}
            </Button>
            <Button variant="subtle" mih={44} loading={busy} onClick={() => void signInWithGoogle()}>
              {t('google.renew')}
            </Button>
          </>
        ) : (
          <Button mih={44} leftSection={<IconBrandGoogle size={18} aria-hidden="true" />} loading={busy} disabled={clientId === ''} onClick={() => void signInWithGoogle()}>
            {t('google.signIn')}
          </Button>
        )}
      </Group>
      {clientId === '' && !signedIn && (
        <Text size="xs" c="dimmed">
          {t('google.needsClientId')}
        </Text>
      )}
    </Stack>
  );
}

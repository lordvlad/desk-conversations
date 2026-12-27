import { Alert, Button, Code, Group, List, Stack, Text } from '@mantine/core';
import { IconBrandWindows, IconKey } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { azureRedirectUris, missingOAuthFields, parseAzureConfig, type SttEngine } from '@dc/engines';
import { useCredentialSummary } from '../../components/engines/CredentialEditor';
import { useSettings } from '../../state/hooks';
import { azureAuthStore, signInWithMicrosoft, signOutOfMicrosoft } from './msal';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Engine-card section for Azure in Entra mode: sign-in state, the redirect URIs to register, sign in / out. */
export function AzureSignIn({ engine }: { engine: SttEngine }) {
  const { t, i18n } = useTranslation('azure');
  const tr = t as unknown as Tr;
  const stored = useSettings((s) => s.engineConfigs[engine.id]);
  const cfg = parseAzureConfig(stored);
  const { summary } = useCredentialSummary(engine.id);
  const auth = useStore(azureAuthStore);
  const missing = missingOAuthFields(cfg);
  const busy = auth.status === 'redirecting' || auth.status === 'working';
  const signedIn = summary?.kind === 'oauth';
  const expired = signedIn && summary.expiresAt !== undefined && summary.expiresAt <= Date.now();
  const date = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  const id = `dc-azure-signin`;

  return (
    <Stack gap="sm" role="group" aria-labelledby={`${id}-title`}>
      <Group gap={8} wrap="nowrap">
        <IconKey size={18} aria-hidden="true" />
        <Text id={`${id}-title`} fw={600}>
          {t('signin.title')}
        </Text>
      </Group>
      <Text size="sm">{t('signin.intro')}</Text>

      {missing.length > 0 && (
        <Alert color="orange" variant="light" p="xs" role="status">
          {t('signin.missing', { fields: missing.map((f) => tr(`signin.field.${f}`)).join(', ') })}
        </Alert>
      )}

      <Stack gap={4}>
        <Text size="sm" c="dimmed">
          {t('signin.redirectTitle')}
        </Text>
        <List size="sm" spacing={2} listStyleType="none" data-testid="azure-redirect-uris">
          {azureRedirectUris(window.location).map((uri) => (
            <List.Item key={uri}>
              <Code>{uri}</Code>
            </List.Item>
          ))}
        </List>
      </Stack>

      <Text size="sm" role="status" data-testid="azure-signin-state">
        {busy
          ? t(auth.status === 'redirecting' ? 'signin.starting' : 'signin.working')
          : expired
            ? t('signin.expired')
            : signedIn && summary.expiresAt !== undefined
              ? t('signin.signedIn', { date: date(summary.expiresAt) })
              : signedIn
                ? t('credentials.storedOauth', { ns: 'cloud' })
                : t('signin.signedOut')}
      </Text>

      <Group gap="sm">
        <Button
          mih={44}
          leftSection={<IconBrandWindows size={18} aria-hidden="true" />}
          disabled={missing.length > 0}
          loading={busy}
          onClick={() => void signInWithMicrosoft()}
        >
          {t(signedIn ? 'signin.signInAgain' : 'signin.signIn')}
        </Button>
        {signedIn && (
          <Button variant="default" mih={44} onClick={() => void signOutOfMicrosoft()}>
            {t('signin.signOut')}
          </Button>
        )}
      </Group>

      {auth.status === 'error' && (
        <Alert color="red" variant="light" p="xs" role="alert">
          {t('signin.failed', { message: auth.message ?? '' })}
        </Alert>
      )}
      {auth.status === 'store-failed' && (
        <Alert color="red" variant="light" p="xs" role="alert">
          {t('signin.storeFailed')}
        </Alert>
      )}
      {auth.status === 'done' && (
        <Alert color="green" variant="light" p="xs" role="status">
          {t('signin.done')}
        </Alert>
      )}
    </Stack>
  );
}

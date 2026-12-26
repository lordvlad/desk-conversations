import { Alert, Button, Group, Loader, Stack, Text } from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { webSpeechLocal } from '@dc/engines';
import { speechLanguageForLocale } from '../../i18n';
import { useSettings } from '../../state/hooks';

type Availability = Awaited<ReturnType<typeof webSpeechLocal.availability>>;

const POLL_MS = 2000;

/**
 * On-device language pack control for the Web Speech engine (`processLocally`): shows whether the pack of the
 * current speech language is installed and offers the install. The browser reports no progress, so while a
 * download is running the availability is polled.
 */
export function WebSpeechLocalPack() {
  const { t } = useTranslation('engines');
  const { i18n } = useTranslation();
  const setting = useSettings((s) => s.speechLanguage);
  const language = setting ?? speechLanguageForLocale(i18n.language === 'de' ? 'de' : 'en');
  const [state, setState] = useState<Availability | 'checking'>('checking');
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setState(await webSpeechLocal.availability(language));
    } catch {
      setState('unsupported');
    }
  }, [language]);

  useEffect(() => {
    setState('checking');
    setFailed(false);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (state !== 'downloading') return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [state, refresh]);

  const install = async () => {
    setFailed(false);
    setInstalling(true);
    try {
      await webSpeechLocal.install(language);
    } catch {
      setFailed(true);
    } finally {
      setInstalling(false);
      await refresh();
    }
  };

  const busy = installing || state === 'downloading';
  return (
    <Stack gap="xs" aria-labelledby="dc-wsl-title" role="group">
      <Text id="dc-wsl-title" fw={600} size="sm">
        {t('webspeech.local.title')}
      </Text>
      <Group gap="sm" align="center" wrap="wrap">
        <Text size="sm" role="status" aria-live="polite">
          {t('webspeech.local.language', { language })} {' · '}
          {state === 'checking' ? t('webspeech.local.checking') : t(`webspeech.local.state.${state}`)}
        </Text>
        {busy && <Loader size="sm" aria-label={t('webspeech.local.installing')} />}
        {(state === 'downloadable' || busy) && (
          <Button
            size="sm"
            mih={44}
            leftSection={<IconDownload size={16} aria-hidden="true" />}
            onClick={() => void install()}
            disabled={busy}
            loading={installing}
          >
            {busy ? t('webspeech.local.installing') : t('webspeech.local.install')}
          </Button>
        )}
      </Group>
      <Text size="xs" c="dimmed">
        {t('webspeech.local.hint')}
      </Text>
      {failed && (
        <Alert color="red" variant="light" role="alert">
          {t('webspeech.local.failed')}
        </Alert>
      )}
    </Stack>
  );
}

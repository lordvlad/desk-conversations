import { Alert, Button, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { IconDownload, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { speechLanguageLabel } from '../../../lib/languages';
import { NativeSpeechRecognizer } from '../../native-android/plugins/nativeSpeechRecognizer';
import { useSessionLanguage, useSpeechPack } from '../hooks';
import { errorMessage } from '../native';
import { canDownloadSpeechPack, isSpeechPackPending } from '../speechPack';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Language pack of Android's own recognizer for the session language: status + download (API 33+). */
export function SpeechPackSettings() {
  const { t } = useTranslation('android');
  const tr = t as unknown as Tr;
  const language = useSessionLanguage();
  const { view, refresh } = useSpeechPack(language);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();

  const download = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await NativeSpeechRecognizer.downloadModel({ language });
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setStarting(false);
      await refresh();
    }
  };

  const pending = isSpeechPackPending(view) || starting;
  const stateText = view === 'checking' ? tr('speechPack.checking') : tr(view === 'needsApi' || view === 'unavailable' ? `speechPack.${view}` : `speechPack.state.${view}`);

  return (
    <Stack gap="sm" component="section" aria-labelledby="dc-android-pack-title">
      <Title order={3} size="h4" id="dc-android-pack-title">
        {t('speechPack.title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('speechPack.intro')}
      </Text>
      <Text size="sm" fw={500}>
        {t('speechPack.language', { language: speechLanguageLabel(language) })}
      </Text>
      <Group gap="sm" wrap="wrap" align="center">
        <Text size="sm" role="status" aria-live="polite">
          {stateText}
        </Text>
        {pending && <Loader size="sm" aria-label={t('speechPack.downloading')} />}
      </Group>
      <Group gap="sm">
        {(canDownloadSpeechPack(view) || pending) && (
          <Button
            mih={44}
            leftSection={<IconDownload size={18} aria-hidden />}
            loading={starting}
            disabled={pending}
            onClick={() => void download()}
          >
            {pending ? t('speechPack.downloading') : t('speechPack.download')}
          </Button>
        )}
        <Button mih={44} variant="default" leftSection={<IconRefresh size={18} aria-hidden />} onClick={() => void refresh()}>
          {t('speechPack.refresh')}
        </Button>
      </Group>
      {failure && (
        <Alert color="red" variant="light" role="alert">
          {t('speechPack.failed', { message: failure })}
        </Alert>
      )}
    </Stack>
  );
}

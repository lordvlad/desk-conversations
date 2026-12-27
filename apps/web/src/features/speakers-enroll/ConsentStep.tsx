import { Alert, Button, List, Stack, Text, Title } from '@mantine/core';
import { IconFingerprint, IconShieldLock } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { enrollStore } from './enrollStore';

/** First-time consent: a voiceprint is biometric data (§11). Agreement is stored in `attribution.voiceprintConsent`. */
export function ConsentStep({ backTo }: { backTo: string }) {
  const { t } = useTranslation('enrollment');
  return (
    <Stack gap="lg">
      <Stack gap="xs">
        <Title order={2} size="h3">
          {t('consent.title')}
        </Title>
        <Text>{t('consent.intro')}</Text>
      </Stack>
      <Alert variant="light" color="blue" icon={<IconFingerprint aria-hidden />} title={t('consent.biometricTitle')}>
        <List size="sm" spacing="xs" icon={<IconShieldLock size={18} aria-hidden />}>
          <List.Item>{t('consent.points.biometric')}</List.Item>
          <List.Item>{t('consent.points.encrypted')}</List.Item>
          <List.Item>{t('consent.points.neverUploaded')}</List.Item>
          <List.Item>{t('consent.points.delete')}</List.Item>
          <List.Item>{t('consent.points.others')}</List.Item>
        </List>
      </Alert>
      <Stack gap="xs">
        <Button size="lg" mih={56} onClick={() => enrollStore.getState().acceptConsent()}>
          {t('consent.agree')}
        </Button>
        <Button component="a" href={`#${backTo}`} variant="subtle" size="md" mih={44}>
          {t('consent.decline')}
        </Button>
      </Stack>
    </Stack>
  );
}

import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { settleVaultPrompt, vaultPromptStore } from '../../vault';

/** "Keys are stored encrypted but the key lives in this browser profile…" — asked once before the first secret is saved. */
export function AcknowledgeDialog() {
  const { t } = useTranslation('vault');
  const opened = useStore(vaultPromptStore, (s) => s.acknowledge);
  const close = (ok: boolean) => settleVaultPrompt('acknowledge', ok);
  return (
    <Modal
      opened={opened}
      onClose={() => close(false)}
      title={t('ack.title')}
      centered
      size="sm"
      trapFocus
      returnFocus
      closeOnClickOutside={false}
      closeButtonProps={{ 'aria-label': t('ack.cancel'), style: { minWidth: 44, minHeight: 44 } }}
    >
      <Stack gap="md">
        <Text size="md">{t('ack.body')}</Text>
        <Text size="sm" c="dimmed">
          {t('ack.hint')}
        </Text>
        <Group justify="flex-end" gap="sm">
          <Button variant="default" size="md" mih={44} data-autofocus onClick={() => close(false)}>
            {t('ack.cancel')}
          </Button>
          <Button size="md" mih={44} onClick={() => close(true)}>
            {t('ack.confirm')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

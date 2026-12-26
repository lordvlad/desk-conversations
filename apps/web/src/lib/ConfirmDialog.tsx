import { Button, Group, Modal, Text } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export type ConfirmDialogProps = {
  opened: boolean;
  title: string;
  /** body text */
  children: ReactNode;
  confirmLabel: string;
  /** `red` for destructive confirmations (default) */
  confirmColor?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
};

/** Small confirmation modal. Focus starts on "Cancel", so Enter never destroys data by accident. */
export function ConfirmDialog({ opened, title, children, confirmLabel, confirmColor = 'red', onConfirm, onClose }: ConfirmDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={title} centered size="sm" trapFocus returnFocus>
      <Text size="md">{children}</Text>
      <Group justify="flex-end" mt="lg" gap="sm">
        <Button variant="default" size="md" mih={44} data-autofocus onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button color={confirmColor} size="md" mih={44} loading={busy} onClick={() => void confirm()}>
          {confirmLabel}
        </Button>
      </Group>
    </Modal>
  );
}

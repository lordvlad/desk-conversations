import { Button, Group, Modal, PasswordInput, Stack, Text } from '@mantine/core';
import { IconAlertCircle, IconFingerprint, IconLockOpen } from '@tabler/icons-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { settleVaultPrompt, useVault, vaultErrorKey, vaultManager, vaultPromptStore } from '../../vault';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const TOUCH = { input: { minHeight: 44 } };

/**
 * Global unlock prompt. Opens whenever something asks for the key of a locked vault (`vaultManager.getKey()`), on
 * any screen. Resolves the waiting caller: unlocked → `true`, Cancel / Esc / close → `false`.
 */
export function UnlockModal() {
  const { t } = useTranslation('vault');
  const tr = t as unknown as Tr;
  const opened = useStore(vaultPromptStore, (s) => s.unlock);
  const vault = useVault();
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // unlocked through any path (e.g. another tab's passkey prompt) → done
  useEffect(() => {
    if (opened && vault.state === 'unlocked') settleVaultPrompt('unlock', true);
  }, [opened, vault.state]);

  useEffect(() => {
    if (!opened) {
      setPassphrase('');
      setError(null);
      setBusy(false);
    }
  }, [opened]);

  const cancel = () => settleVaultPrompt('unlock', false);

  const run = async (op: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await op();
    } catch (e) {
      setError(tr(vaultErrorKey(e)));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (passphrase.length > 0) void run(() => vaultManager.unlockWithPassphrase(passphrase));
  };

  const passkey = vault.mode === 'passkey';

  return (
    <Modal
      opened={opened}
      onClose={cancel}
      title={t('unlock.title')}
      centered
      size="sm"
      trapFocus
      returnFocus
      closeOnClickOutside={false}
      closeButtonProps={{ 'aria-label': t('unlock.cancel'), style: { minWidth: 44, minHeight: 44 } }}
    >
      <form onSubmit={submit} noValidate>
        <Stack gap="md">
          <Text size="sm">{passkey ? t('unlock.passkeyHint') : t('unlock.passphraseHint')}</Text>
          {!passkey && (
            <PasswordInput
              label={t('unlock.passphraseLabel')}
              value={passphrase}
              onChange={(e) => setPassphrase(e.currentTarget.value)}
              autoComplete="current-password"
              data-autofocus
              size="md"
              styles={TOUCH}
              error={error !== null}
              disabled={busy}
            />
          )}
          {error !== null && (
            <Group gap="xs" wrap="nowrap" align="flex-start" role="alert">
              <IconAlertCircle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <Text size="sm" c="red.8" fw={500}>
                {error}
              </Text>
            </Group>
          )}
          <Group justify="flex-end" gap="sm">
            <Button variant="default" size="md" mih={44} onClick={cancel} disabled={busy}>
              {t('unlock.cancel')}
            </Button>
            {passkey ? (
              <Button
                size="md"
                mih={44}
                data-autofocus
                leftSection={<IconFingerprint size={18} aria-hidden="true" />}
                loading={busy}
                onClick={() => void run(() => vaultManager.unlockWithPasskey())}
              >
                {t('unlock.usePasskey')}
              </Button>
            ) : (
              <Button type="submit" size="md" mih={44} leftSection={<IconLockOpen size={18} aria-hidden="true" />} loading={busy} disabled={passphrase.length === 0}>
                {t('unlock.submit')}
              </Button>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            {t('unlock.forgot')}
          </Text>
        </Stack>
      </form>
    </Modal>
  );
}

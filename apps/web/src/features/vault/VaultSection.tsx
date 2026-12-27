import { Badge, Button, Checkbox, Divider, Group, NativeSelect, Paper, PasswordInput, Stack, Table, Text, Title, VisuallyHidden } from '@mantine/core';
import { IconAlertCircle, IconCheck, IconFingerprint, IconKey, IconLock, IconLockOpen, IconDeviceDesktop } from '@tabler/icons-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_IDLE_LOCK_MINUTES,
  IDLE_LOCK_EXTRA_KEY,
  IDLE_LOCK_OPTIONS,
  MIN_PASSPHRASE_LENGTH,
  deleteCredential,
  detectPasskeySupport,
  listCredentialEngines,
  normalizeIdleMinutes,
  type CredentialSummary,
  type PasskeySupport,
} from '@dc/store';
import { ConfirmDialog } from '../../lib/ConfirmDialog';
import { useSettings } from '../../state/hooks';
import { useVault, vaultErrorKey, vaultManager, writeIdleLockMinutes } from '../../vault';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type Status = { kind: 'ok' | 'error'; text: string };
type Danger = 'deleteAll' | 'erase';

const TOUCH = { input: { minHeight: 44 } };

function OptionCard({ title, active, children }: { title: string; active: boolean; children: ReactNode }) {
  const { t } = useTranslation('vault');
  return (
    <Paper withBorder p="md" radius="md" component="section" aria-label={title} data-active={active ? '' : undefined}>
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="nowrap">
          <Title order={4} size="h5">
            {title}
          </Title>
          {active && (
            <Badge variant="light" size="lg" leftSection={<IconCheck size={14} aria-hidden="true" />}>
              {t('protection.active')}
            </Badge>
          )}
        </Group>
        {children}
      </Stack>
    </Paper>
  );
}

export function VaultSection() {
  const { t, i18n } = useTranslation(['vault', 'common']);
  const tr = t as unknown as Tr;
  const lang = i18n.language;
  const vault = useVault();
  const idleMinutes = useSettings((s) => normalizeIdleMinutes(s.extras[IDLE_LOCK_EXTRA_KEY] ?? DEFAULT_IDLE_LOCK_MINUTES));

  const [support, setSupport] = useState<PasskeySupport>('unknown');
  const [credentials, setCredentials] = useState<CredentialSummary[] | undefined>(undefined);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Danger | null>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [ack, setAck] = useState(false);

  useEffect(() => {
    let live = true;
    void detectPasskeySupport().then((s) => live && setSupport(s));
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      setCredentials(await listCredentialEngines());
    } catch {
      setCredentials([]);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh, vault.mode]);

  /** Runs a vault operation with busy state, one result line and a refresh of the stored-key list. */
  const run = async (op: () => Promise<void>, doneKey: string) => {
    setBusy(true);
    setStatus({ kind: 'ok', text: t('feedback.working') });
    try {
      await op();
      setStatus({ kind: 'ok', text: tr(doneKey) });
      return true;
    } catch (e) {
      setStatus({ kind: 'error', text: tr(vaultErrorKey(e)) });
      return false;
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const clearForm = () => {
    setCurrent('');
    setNext('');
    setRepeat('');
  };

  const submitPassphrase = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== repeat) {
      setStatus({ kind: 'error', text: t('protection.passphrase.mismatch') });
      return;
    }
    const changing = vault.mode === 'passphrase';
    const ok = await run(
      () => (changing ? vaultManager.changePassphrase(current, next) : vaultManager.setupPassphrase(next)),
      changing ? 'feedback.passphraseChanged' : 'feedback.passphraseSet',
    );
    if (ok) clearForm();
  };

  const modeLabel = tr(`status.mode.${vault.mode}`);
  const unlocked = vault.state === 'unlocked';
  const fmtDate = (ms: number) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(ms);
  const fmtDateTime = (ms: number) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  const engineLabel = (id: string) => (i18n.exists(`${id}:label`) ? tr(`${id}:label`) : id);
  const idleData = IDLE_LOCK_OPTIONS.map((m) => ({ value: String(m), label: m === 0 ? t('idle.never') : t('idle.minutes', { count: m }) }));
  const hasVaultData = !(vault.mode === 'local' && vault.loaded);

  return (
    <Stack gap="xl">
      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('status.heading')}
        </Title>
        <Group gap="sm" wrap="wrap" align="center">
          <Text size="sm" fw={600}>
            {t('status.protection')}:
          </Text>
          <Badge variant="light" size="lg" leftSection={vault.mode === 'passkey' ? <IconFingerprint size={14} aria-hidden="true" /> : vault.mode === 'passphrase' ? <IconKey size={14} aria-hidden="true" /> : <IconDeviceDesktop size={14} aria-hidden="true" />}>
            {modeLabel}
          </Badge>
          <Badge
            variant={unlocked ? 'light' : 'filled'}
            color={unlocked ? 'teal' : 'orange'}
            size="lg"
            leftSection={unlocked ? <IconLockOpen size={14} aria-hidden="true" /> : <IconLock size={14} aria-hidden="true" />}
          >
            {unlocked ? t('status.state.unlocked') : t('status.state.locked')}
          </Badge>
        </Group>
        {vault.mode === 'local' ? (
          <Text size="sm" c="dimmed">
            {t('status.localNote')}
          </Text>
        ) : (
          <>
            {unlocked && vault.unlockedAt !== null && (
              <Text size="sm" c="dimmed">
                {t('status.unlockedSince', { time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(vault.unlockedAt) })}
              </Text>
            )}
            <Group>
              {unlocked ? (
                <Button
                  variant="default"
                  mih={44}
                  leftSection={<IconLock size={18} aria-hidden="true" />}
                  onClick={() => {
                    vaultManager.lock();
                    setStatus({ kind: 'ok', text: t('feedback.locked') });
                  }}
                >
                  {t('status.lockNow')}
                </Button>
              ) : (
                <Button mih={44} leftSection={<IconLockOpen size={18} aria-hidden="true" />} onClick={() => void vaultManager.getKey().catch(() => undefined)}>
                  {t('status.unlock')}
                </Button>
              )}
            </Group>
            {unlocked && (
              <Text size="xs" c="dimmed">
                {t('status.lockHint')}
              </Text>
            )}
          </>
        )}
        <Text size="sm" role={status?.kind === 'error' ? 'alert' : 'status'} aria-live="polite" c={status?.kind === 'error' ? 'red.8' : undefined} fw={status?.kind === 'error' ? 500 : undefined}>
          {status?.kind === 'error' && <IconAlertCircle size={16} aria-hidden="true" style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />}
          {status?.text}
        </Text>
      </Stack>

      <Divider />

      <Stack gap="md">
        <Title order={3} size="h4">
          {t('protection.heading')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('protection.intro')}
        </Text>

        <OptionCard title={t('protection.passkey.title')} active={vault.mode === 'passkey'}>
          <Text size="sm">{t('protection.passkey.description')}</Text>
          {support === 'unknown' && (
            <Text size="sm" c="dimmed">
              {t('protection.passkey.unknown')}
            </Text>
          )}
          {support === 'unsupported' && (
            <Text size="sm" c="dimmed">
              {t('protection.passkey.unsupported')}
            </Text>
          )}
          <Group>
            <Button
              mih={44}
              variant={vault.mode === 'passkey' ? 'default' : 'filled'}
              leftSection={<IconFingerprint size={18} aria-hidden="true" />}
              disabled={busy || support === 'unsupported'}
              onClick={() => void run(() => vaultManager.setupPasskey(), 'feedback.passkeySet')}
            >
              {vault.mode === 'passkey' ? t('protection.passkey.replace') : t('protection.passkey.setup')}
            </Button>
          </Group>
        </OptionCard>

        <OptionCard title={t('protection.passphrase.title')} active={vault.mode === 'passphrase'}>
          <Text size="sm">{t('protection.passphrase.description')}</Text>
          <form onSubmit={(e) => void submitPassphrase(e)} noValidate>
            <Stack gap="sm">
              {vault.mode === 'passphrase' && (
                <PasswordInput
                  label={t('protection.passphrase.current')}
                  value={current}
                  onChange={(e) => setCurrent(e.currentTarget.value)}
                  autoComplete="current-password"
                  size="md"
                  styles={TOUCH}
                />
              )}
              <PasswordInput
                label={t('protection.passphrase.new')}
                description={t('protection.passphrase.hint', { min: MIN_PASSPHRASE_LENGTH })}
                value={next}
                onChange={(e) => setNext(e.currentTarget.value)}
                autoComplete="new-password"
                size="md"
                styles={TOUCH}
              />
              <PasswordInput
                label={t('protection.passphrase.confirm')}
                value={repeat}
                onChange={(e) => setRepeat(e.currentTarget.value)}
                autoComplete="new-password"
                size="md"
                styles={TOUCH}
              />
              <Group>
                <Button
                  type="submit"
                  mih={44}
                  variant={vault.mode === 'passphrase' ? 'default' : 'filled'}
                  leftSection={<IconKey size={18} aria-hidden="true" />}
                  loading={busy}
                  disabled={next.length === 0 || repeat.length === 0 || (vault.mode === 'passphrase' && current.length === 0)}
                >
                  {vault.mode === 'passphrase' ? t('protection.passphrase.change') : t('protection.passphrase.set')}
                </Button>
              </Group>
            </Stack>
          </form>
        </OptionCard>

        <OptionCard title={t('protection.local.title')} active={vault.mode === 'local' && vault.localAckAt !== null}>
          <Text size="sm">{t('protection.local.description')}</Text>
          {vault.mode === 'local' && vault.localAckAt !== null ? (
            <Text size="sm" c="dimmed">
              {t('protection.local.ackedAt', { date: fmtDate(vault.localAckAt) })}
            </Text>
          ) : (
            <>
              <Checkbox label={t('protection.local.ack')} checked={ack} onChange={(e) => setAck(e.currentTarget.checked)} size="md" />
              <Group>
                <Button
                  mih={44}
                  variant="default"
                  leftSection={<IconDeviceDesktop size={18} aria-hidden="true" />}
                  disabled={busy || !ack}
                  onClick={() => void run(() => vaultManager.useLocalKey({ acknowledged: ack }), 'feedback.localSet').then((ok) => ok && setAck(false))}
                >
                  {t('protection.local.use')}
                </Button>
              </Group>
            </>
          )}
        </OptionCard>
      </Stack>

      <Divider />

      <Stack gap="xs">
        <Title order={3} size="h4">
          {t('idle.heading')}
        </Title>
        <NativeSelect
          label={t('idle.label')}
          description={t('idle.hint')}
          data={idleData}
          value={String(idleMinutes)}
          disabled={vault.mode === 'local'}
          onChange={(e) => writeIdleLockMinutes(Number(e.currentTarget.value))}
          size="md"
          styles={TOUCH}
          maw={320}
        />
        {vault.mode === 'local' && (
          <Text size="sm" c="dimmed">
            {t('idle.disabled')}
          </Text>
        )}
      </Stack>

      <Divider />

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('credentials.heading')}
        </Title>
        {credentials === undefined ? (
          <Text size="sm">{t('common:loading')}</Text>
        ) : credentials.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t('credentials.empty')}
          </Text>
        ) : (
          <Table.ScrollContainer minWidth={480}>
            <Table verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{t('credentials.engine')}</Table.Th>
                  <Table.Th scope="col">{t('credentials.kind')}</Table.Th>
                  <Table.Th scope="col">{t('credentials.created')}</Table.Th>
                  <Table.Th scope="col">{t('credentials.expires')}</Table.Th>
                  <Table.Th scope="col">
                    <VisuallyHidden>{t('credentials.actions')}</VisuallyHidden>
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {credentials.map((c) => (
                  <Table.Tr key={c.engineId}>
                    <Table.Th scope="row" fw={500}>
                      {engineLabel(c.engineId)}
                    </Table.Th>
                    <Table.Td>{tr(`credentials.kinds.${c.kind}`)}</Table.Td>
                    <Table.Td>{fmtDateTime(c.createdAt)}</Table.Td>
                    <Table.Td>{c.expiresAt !== undefined ? fmtDateTime(c.expiresAt) : t('credentials.noExpiry')}</Table.Td>
                    <Table.Td>
                      <Button
                        color="red"
                        variant="light"
                        mih={44}
                        aria-label={t('credentials.deleteLabel', { engine: engineLabel(c.engineId) })}
                        onClick={() => void deleteCredential(c.engineId).then(refresh)}
                      >
                        {t('credentials.delete')}
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>

      <Divider />

      <Stack gap="sm">
        <Title order={3} size="h4">
          {t('danger.heading')}
        </Title>
        <Group gap="sm" wrap="wrap">
          <Button color="red" variant="light" mih={44} onClick={() => setConfirm('deleteAll')}>
            {t('danger.deleteAll.button')}
          </Button>
        </Group>
        {hasVaultData && (
          <Stack gap="xs">
            <Text size="sm" c="dimmed">
              {t('danger.erase.hint')}
            </Text>
            <Group>
              <Button color="red" variant="outline" mih={44} onClick={() => setConfirm('erase')}>
                {t('danger.erase.button')}
              </Button>
            </Group>
          </Stack>
        )}
      </Stack>

      <ConfirmDialog
        opened={confirm === 'deleteAll'}
        title={t('danger.deleteAll.title')}
        confirmLabel={t('danger.deleteAll.button')}
        onConfirm={async () => {
          await run(() => vaultManager.deleteAllKeys(), 'danger.deleteAll.done');
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('danger.deleteAll.confirm')}
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirm === 'erase'}
        title={t('danger.erase.title')}
        confirmLabel={t('danger.erase.confirmButton')}
        onConfirm={async () => {
          const ok = await run(() => vaultManager.resetEverything(), 'danger.erase.done');
          if (ok) clearForm();
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      >
        {t('danger.erase.confirm')}
      </ConfirmDialog>
    </Stack>
  );
}

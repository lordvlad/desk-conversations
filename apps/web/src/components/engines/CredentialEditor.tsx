import { Alert, Button, Group, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import { IconKey, IconLock } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deleteCredential, listCredentialEngines, saveCredential, type CredentialSummary } from '@dc/store';
import type { EngineCredentialField, SttEngine } from '@dc/engines';
import { ensureVaultReady } from '../../vault';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export const CREDENTIALS_CHANGED = 'dc-credentials-changed';

/** Re-reads the stored credential summary on mount, after our own changes and whenever another part of the app (vault settings) changes them. */
export function useCredentialSummary(engineId: string): { summary: CredentialSummary | undefined | null; refresh(): Promise<void> } {
  const [summary, setSummary] = useState<CredentialSummary | undefined | null>(null);
  const refresh = useCallback(async () => {
    try {
      setSummary((await listCredentialEngines()).find((c) => c.engineId === engineId));
    } catch {
      setSummary(undefined);
    }
  }, [engineId]);
  useEffect(() => {
    void refresh();
    const on = () => void refresh();
    window.addEventListener(CREDENTIALS_CHANGED, on);
    return () => window.removeEventListener(CREDENTIALS_CHANGED, on);
  }, [refresh]);
  return { summary, refresh };
}

const clean = (v: string) => v.replace(/\s+/g, ' ').trim();

/**
 * Generic credential editor for engines that declare `credentialFields` (API key + optional extras). Values are
 * written to the encrypted vault; stored secrets are never read back into the form.
 */
export function CredentialEditor({ engine }: { engine: SttEngine }) {
  const { t, i18n } = useTranslation('cloud');
  const tr = t as unknown as Tr;
  const fields = engine.credentialFields ?? [];
  const { summary, refresh } = useCredentialSummary(engine.id);
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const idBase = `dc-cred-${engine.id}`;

  const stored = summary !== null && summary !== undefined;
  const showForm = editing || (summary === undefined && !stored);

  const text = (key: string, fallback?: string) => (key && i18n.exists(key) ? tr(key) : (fallback ?? ''));
  const missing = fields.filter((f) => f.required !== false && f.kind === 'secret' && clean(values[f.key] ?? '') === '');

  const save = async () => {
    setStatus(null);
    if (missing.length > 0) {
      setStatus({ kind: 'error', text: t('credentials.missing') });
      return;
    }
    setBusy(true);
    try {
      if (!(await ensureVaultReady())) {
        setStatus({ kind: 'error', text: t('credentials.vaultCancelled') });
        return;
      }
      const apiKey = clean(values['apiKey'] ?? '').replace(/\s/g, '');
      const extra: Record<string, string> = {};
      for (const f of fields) {
        if (f.key === 'apiKey') continue;
        const v = clean(values[f.key] ?? '');
        if (v !== '') extra[f.key] = v;
      }
      await saveCredential(engine.id, { kind: 'apiKey', apiKey, ...(Object.keys(extra).length ? { extra } : {}) });
      setValues({});
      setEditing(false);
      setStatus({ kind: 'ok', text: t('credentials.saved') });
      window.dispatchEvent(new Event(CREDENTIALS_CHANGED));
      await refresh();
    } catch {
      setStatus({ kind: 'error', text: t('credentials.saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await deleteCredential(engine.id);
      setStatus({ kind: 'ok', text: t('credentials.removed') });
      window.dispatchEvent(new Event(CREDENTIALS_CHANGED));
      await refresh();
    } catch {
      setStatus({ kind: 'error', text: t('credentials.saveFailed') });
    } finally {
      setBusy(false);
    }
  };

  const renderField = (f: EngineCredentialField) => {
    const common = {
      id: `${idBase}-${f.key}`,
      label: text(f.labelKey, f.key),
      description: f.descriptionKey ? text(f.descriptionKey) : undefined,
      value: values[f.key] ?? '',
      onChange: (e: { currentTarget: { value: string } }) => {
        // read before the state updater runs: React clears `currentTarget` once the event handler returned
        const next = e.currentTarget.value;
        setValues((v) => ({ ...v, [f.key]: next }));
      },
      autoComplete: 'off',
      spellCheck: false,
      withAsterisk: f.required !== false && f.kind === 'secret',
      styles: { input: { minHeight: 44 } },
      ...(f.placeholder ? { placeholder: f.placeholder } : {}),
    } as const;
    return f.kind === 'secret' ? <PasswordInput key={f.key} {...common} /> : <TextInput key={f.key} {...common} autoCapitalize="off" />;
  };

  if (fields.length === 0) return null;
  const date = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);

  return (
    <Stack gap="sm" role="group" aria-labelledby={`${idBase}-title`}>
      <Group gap={8} wrap="nowrap">
        <IconKey size={18} aria-hidden="true" />
        <Text id={`${idBase}-title`} fw={600}>
          {t('credentials.title')}
        </Text>
      </Group>

      {stored && !editing && (
        <Text size="sm" role="status">
          <IconLock size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} />{' '}
          {summary.kind === 'oauth' ? t('credentials.storedOauth') : t('credentials.stored', { date: date(summary.createdAt) })}
        </Text>
      )}
      {summary === undefined && !editing && <Text size="sm" c="dimmed">{t('credentials.none')}</Text>}

      {showForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Stack gap="sm">
            {fields.map(renderField)}
            <Group gap="sm">
              <Button type="submit" mih={44} loading={busy}>
                {t('credentials.save')}
              </Button>
              {editing && (
                <Button variant="default" mih={44} onClick={() => (setEditing(false), setValues({}), setStatus(null))}>
                  {t('credentials.cancel')}
                </Button>
              )}
            </Group>
            <Text size="xs" c="dimmed">
              {t('credentials.encryptionNote')}
            </Text>
          </Stack>
        </form>
      )}

      {stored && !editing && (
        <Group gap="sm">
          <Button variant="default" mih={44} onClick={() => setEditing(true)}>
            {t('credentials.replace')}
          </Button>
          <Button variant="light" color="red" mih={44} loading={busy} onClick={() => void remove()}>
            {t('credentials.remove')}
          </Button>
        </Group>
      )}

      {status && (
        <Alert color={status.kind === 'ok' ? 'green' : 'red'} variant="light" p="xs" role={status.kind === 'ok' ? 'status' : 'alert'}>
          {status.text}
        </Alert>
      )}
    </Stack>
  );
}

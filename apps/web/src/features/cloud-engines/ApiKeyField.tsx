import { Alert, Button, Group, PasswordInput, Stack, Text } from '@mantine/core';
import { IconCheck, IconPlugConnected, IconTrash, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { KeyTestable, MintOutcome, SttEngine } from '@dc/engines';
import { deleteCredential, getCredential, saveCredential } from '@dc/store';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
type TestState = { kind: 'idle' } | { kind: 'running' } | { kind: 'ok'; via: MintOutcome['via']; ms: number } | { kind: 'error'; code: string; message: string };

const isTestable = (e: SttEngine): e is SttEngine & KeyTestable => typeof (e as Partial<KeyTestable>).testKey === 'function';

/** API-key editor + *Test* button for the engines that need a minted token (DESIGN §3). The key lives in the credential vault. */
export function ApiKeyField({ engine }: { engine: SttEngine }) {
  const { t } = useTranslation('cloud');
  const tr = t as unknown as Tr;
  const [saved, setSaved] = useState<boolean | undefined>();
  const [draft, setDraft] = useState('');
  const [test, setTest] = useState<TestState>({ kind: 'idle' });
  const id = `dc-key-${engine.id}`;

  const load = useCallback(async () => {
    try {
      const c = await getCredential(engine.id);
      setSaved(c?.kind === 'apiKey' && c.apiKey !== '');
    } catch {
      setSaved(false);
    }
  }, [engine.id]);
  useEffect(() => void load(), [load]);

  const save = async () => {
    const apiKey = draft.trim();
    if (apiKey === '') return;
    await saveCredential(engine.id, { kind: 'apiKey', apiKey });
    setDraft('');
    setTest({ kind: 'idle' });
    await load();
  };

  const remove = async () => {
    await deleteCredential(engine.id);
    setTest({ kind: 'idle' });
    await load();
  };

  const run = async () => {
    if (!isTestable(engine)) return;
    const typed = draft.trim();
    const stored = typed === '' ? await getCredential(engine.id) : undefined;
    const apiKey = typed !== '' ? typed : stored?.kind === 'apiKey' ? stored.apiKey : '';
    if (apiKey === '') return;
    setTest({ kind: 'running' });
    const t0 = performance.now();
    try {
      const out = await engine.testKey(apiKey);
      setTest({ kind: 'ok', via: out.via, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'unknown';
      setTest({ kind: 'error', code, message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <Stack gap="sm" component="section" aria-labelledby={`${id}-title`}>
      <Text fw={600} id={`${id}-title`}>
        {t('key.title')}
      </Text>
      <PasswordInput
        id={id}
        label={t('key.label')}
        description={saved ? t('key.saved') : t('key.hint')}
        value={draft}
        placeholder={saved ? '••••••••••••' : ''}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
        }}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        styles={{ input: { minHeight: 44, fontSize: 16 } }}
      />
      <Group gap="sm">
        <Button mih={44} onClick={() => void save()} disabled={draft.trim() === ''}>
          {t('key.save')}
        </Button>
        {isTestable(engine) && (
          <Button
            variant="default"
            mih={44}
            leftSection={<IconPlugConnected size={18} aria-hidden="true" />}
            loading={test.kind === 'running'}
            disabled={draft.trim() === '' && !saved}
            onClick={() => void run()}
          >
            {t('key.test')}
          </Button>
        )}
        {saved && (
          <Button variant="subtle" color="red" mih={44} leftSection={<IconTrash size={18} aria-hidden="true" />} onClick={() => void remove()}>
            {t('key.remove')}
          </Button>
        )}
      </Group>
      <div aria-live="polite">
        {test.kind === 'ok' && (
          <Alert color="green" variant="light" p="xs" icon={<IconCheck aria-hidden="true" />}>
            <Text size="sm">{t(test.via === 'relay' ? 'key.okRelay' : 'key.okDirect', { ms: test.ms })}</Text>
          </Alert>
        )}
        {test.kind === 'error' && (
          <Alert color="red" variant="light" p="xs" icon={<IconX aria-hidden="true" />}>
            <Text size="sm">{tr(`errors:engine.${test.code}`, { defaultValue: test.message, message: test.message })}</Text>
          </Alert>
        )}
      </div>
    </Stack>
  );
}

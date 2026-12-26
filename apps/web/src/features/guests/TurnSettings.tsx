import { ActionIcon, Button, Group, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setExtra } from '@dc/store';
import { normalizeTurn } from '@dc/rtc';
import { useSettings } from '../../state/hooks';
import { PUBLIC_SIGNALING_KEY, TURN_KEY, readRelayUrl } from './settingsKeys';

type Row = { urls: string; username: string; credential: string };

const toRow = (t: { urls: string | string[]; username?: string; credential?: string }): Row => ({
  urls: Array.isArray(t.urls) ? t.urls.join(', ') : t.urls,
  username: t.username ?? '',
  credential: t.credential ?? '',
});

/** Settings → Advanced: public signaling switch + TURN servers for guests on other networks (`rtc.turn`). */
export function GuestSettingsBlock() {
  const { t } = useTranslation('guests');
  const stored = useSettings((s) => s.extras[TURN_KEY]);
  const publicSignaling = useSettings((s) => s.extras[PUBLIC_SIGNALING_KEY] !== false);
  const relay = useSettings((s) => (typeof s.extras['relay.url'] === 'string' ? (s.extras['relay.url'] as string) : undefined));
  const [rows, setRows] = useState<Row[]>(() => normalizeTurn(stored).map(toRow));

  // follow external changes (import/reset), but not our own commits while typing
  useEffect(() => {
    const canonical = JSON.stringify(normalizeTurn(rows));
    if (JSON.stringify(normalizeTurn(stored)) !== canonical) setRows(normalizeTurn(stored).map(toRow));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  const commit = (next: Row[]) => {
    setRows(next);
    const turn = normalizeTurn(next);
    setExtra(TURN_KEY, turn.length ? turn : undefined);
  };
  const edit = (i: number, patch: Partial<Row>) => commit(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  return (
    <Stack gap="sm">
      <Title order={3} size="h4">
        {t('advanced.title')}
      </Title>
      <Switch
        label={t('advanced.publicSignaling')}
        description={t('advanced.publicSignalingHint')}
        checked={publicSignaling}
        onChange={(e) => setExtra(PUBLIC_SIGNALING_KEY, e.currentTarget.checked ? undefined : false)}
      />
      <Text size="xs" c="dimmed">
        {relay ?? readRelayUrl() ? t('advanced.relayNote', { url: relay ?? readRelayUrl() }) : t('advanced.relayNone')}
      </Text>
      <Title order={4} size="h5" mt="xs">
        {t('advanced.turnTitle')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('advanced.turnHint')}
      </Text>
      {rows.map((r, i) => (
        <Stack key={i} gap="xs" p="sm" style={{ border: '1px solid var(--dc-border)', borderRadius: 12 }}>
          <TextInput
            label={t('advanced.turnUrls')}
            placeholder={t('advanced.turnUrlsPlaceholder')}
            value={r.urls}
            autoCapitalize="off"
            spellCheck={false}
            styles={{ input: { fontSize: 16 } }}
            onChange={(e) => edit(i, { urls: e.currentTarget.value })}
          />
          <Group grow align="flex-end" wrap="nowrap">
            <TextInput
              label={t('advanced.turnUsername')}
              value={r.username}
              autoCapitalize="off"
              spellCheck={false}
              styles={{ input: { fontSize: 16 } }}
              onChange={(e) => edit(i, { username: e.currentTarget.value })}
            />
            <TextInput
              label={t('advanced.turnCredential')}
              type="password"
              value={r.credential}
              autoComplete="off"
              styles={{ input: { fontSize: 16 } }}
              onChange={(e) => edit(i, { credential: e.currentTarget.value })}
            />
            <ActionIcon
              size={44}
              variant="subtle"
              color="red"
              aria-label={t('advanced.turnRemove', { n: i + 1 })}
              style={{ flex: '0 0 auto' }}
              onClick={() => commit(rows.filter((_, k) => k !== i))}
            >
              <IconTrash size={20} aria-hidden />
            </ActionIcon>
          </Group>
        </Stack>
      ))}
      <Button variant="default" mih={44} onClick={() => setRows([...rows, { urls: '', username: '', credential: '' }])}>
        {t('advanced.turnAdd')}
      </Button>
    </Stack>
  );
}

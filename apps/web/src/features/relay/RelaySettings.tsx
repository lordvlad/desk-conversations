import { Alert, Anchor, Button, Group, List, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconCheck, IconPlugConnected, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkRelay, type RelayCheckResult } from '@dc/engines';
import { useSettings } from '../../state/hooks';
import { commitRelayUrl, RELAY_URL_KEY } from './relayUrl';

const DEPLOY_DOCS = 'https://github.com/lordvlad/desk-conversations#optional-relay-backend';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export function RelaySettings() {
  const { t } = useTranslation('relay');
  const tr = t as unknown as Tr;
  const stored = useSettings((s) => (typeof s.extras[RELAY_URL_KEY] === 'string' ? (s.extras[RELAY_URL_KEY] as string) : ''));
  const [draft, setDraft] = useState(stored);
  const [invalid, setInvalid] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<RelayCheckResult | undefined>();

  useEffect(() => {
    setDraft(stored);
    setResult(undefined);
  }, [stored]);

  const commit = () => {
    const r = commitRelayUrl(draft);
    setInvalid(!r.ok);
    if (r.ok) setDraft(r.url ?? '');
  };

  const test = async () => {
    const r = commitRelayUrl(draft);
    setInvalid(!r.ok);
    if (!r.ok) return;
    if (!r.url) return;
    setTesting(true);
    setResult(undefined);
    try {
      setResult(await checkRelay(r.url));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Stack gap="sm" component="section" aria-labelledby="dc-relay-title">
      <Title order={3} size="h4" id="dc-relay-title">
        {t('title')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('intro')}{' '}
        <Anchor href={DEPLOY_DOCS} target="_blank" rel="noreferrer noopener" size="sm">
          {t('deployLink')}
        </Anchor>
      </Text>
      <Group align="flex-end" gap="sm" wrap="nowrap">
        <TextInput
          label={t('urlLabel')}
          description={t('urlHint')}
          placeholder="https://relay.example.com"
          value={draft}
          onChange={(e) => {
            setDraft(e.currentTarget.value);
            setInvalid(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
          error={invalid ? t('urlInvalid') : undefined}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          style={{ flex: 1, minWidth: 0 }}
          styles={{ input: { minHeight: 44, fontSize: 16 } }}
        />
        <Button
          variant="default"
          mih={44}
          leftSection={<IconPlugConnected size={18} aria-hidden="true" />}
          loading={testing}
          disabled={draft.trim() === ''}
          onClick={() => void test()}
        >
          {t('test')}
        </Button>
      </Group>
      <div aria-live="polite">
        {result?.ok && (
          <Alert color="green" variant="light" icon={<IconCheck aria-hidden="true" />} title={t('result.ok', { target: tr(`target.${result.health.target}`, { defaultValue: result.health.target }), ms: result.latencyMs })}>
            <List size="sm" spacing={2}>
              <List.Item>{t('result.tokens', { list: result.health.features.tokens.join(', ') || '–' })}</List.Item>
              <List.Item>{result.roomsReachable ? t('result.roomsOk') : t('result.roomsFailed')}</List.Item>
              <List.Item>{result.health.features.googleProxy ? t('result.googleOk') : t('result.googleNo')}</List.Item>
            </List>
          </Alert>
        )}
        {result && !result.ok && (
          <Alert color="red" variant="light" icon={<IconX aria-hidden="true" />} title={t('result.failedTitle')}>
            {tr(`result.${result.code}`, { status: result.status })}
          </Alert>
        )}
      </div>
    </Stack>
  );
}

import { Alert, Button, Code, Group, Progress, ScrollArea, Stack, Table, Text, Textarea, Title } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconCopy } from '@tabler/icons-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv, type RuntimeEnv } from '@dc/core';
import { listEngines, subscribeEngines } from '@dc/engines';
import { formatBytes } from '../../components/appearance/files';
import { useSettings } from '../../state/hooks';
import { getIsolationState, subscribeIsolation, type IsolationStateName } from '../../pwa/isolation';
import {
  audioTransportMode,
  collectDiagnostics,
  engineRow,
  readCachedModels,
  type CachedModel,
} from './diagnosticsData';
import { usagePercent, useStorageInfo } from './storage';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const ISOLATION_STATES: readonly IsolationStateName[] = [
  'isolated',
  'reloading',
  'no-service-worker',
  'sw-registration-failed',
  'not-isolated-after-reload',
  'insecure-context',
];

function useIsolation() {
  return useSyncExternalStore(subscribeIsolation, getIsolationState, getIsolationState);
}

function useEngineList() {
  return useSyncExternalStore((cb) => subscribeEngines(() => cb()), listEngines, listEngines);
}

/** Two-column definition list: label → value. */
function Facts({ rows, label }: { rows: [string, ReactNode][]; label: string }) {
  return (
    <Table withRowBorders variant="vertical" layout="fixed" aria-label={label} className="dc-diag-table">
      <Table.Tbody>
        {rows.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Th scope="row" w="45%">
              {k}
            </Table.Th>
            <Table.Td>{v}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <Title order={4} mt="md">
      {children}
    </Title>
  );
}

export function Diagnostics() {
  const { t, i18n } = useTranslation('diagnostics');
  const tr = t as unknown as Tr;
  const iso = useIsolation();
  const engines = useEngineList();
  const engineConfigs = useSettings((s) => s.engineConfigs);
  const { info: storage, refresh: refreshStorage } = useStorageInfo();
  const [models, setModels] = useState<CachedModel[] | null | undefined>(undefined);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackJson, setFallbackJson] = useState('');
  const env: RuntimeEnv = getRuntimeEnv();
  const yes = (v: boolean) => (v ? t('yes') : t('no'));
  const lang = i18n.language;

  useEffect(() => {
    let live = true;
    void readCachedModels().then((m) => live && setModels(m));
    return () => {
      live = false;
    };
  }, []);

  const state: IsolationStateName = ISOLATION_STATES.includes(iso.state) ? iso.state : 'not-isolated-after-reload';
  const isolated = state === 'isolated';
  const transport = audioTransportMode(env);

  const copy = async () => {
    setCopyState('idle');
    setFallbackJson('');
    const json = JSON.stringify(await collectDiagnostics(), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
      setFallbackJson(json);
    }
  };

  const capabilityLabel = (v: boolean | string): string => (typeof v === 'boolean' ? yes(v) : v);

  return (
    <Stack gap="md" className="dc-diag" aria-labelledby="dc-diag-title" role="region">
      <div>
        <Title order={3} id="dc-diag-title">
          {t('title')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('intro')}
        </Text>
      </div>

      <Alert
        color={isolated ? 'teal' : 'orange'}
        variant="light"
        icon={isolated ? <IconCheck aria-hidden="true" /> : <IconAlertTriangle aria-hidden="true" />}
        title={tr(`isolation.state.${state}.title`)}
      >
        <Stack gap={6}>
          <Text size="sm">{tr(`isolation.state.${state}.text`)}</Text>
          <Text size="sm" fw={600}>
            {isolated ? t('isolation.modeShared') : t('isolation.modeFallback')}
          </Text>
        </Stack>
      </Alert>

      <Facts
        label={t('isolation.title')}
        rows={[
          [t('isolation.crossOriginIsolated'), yes(iso.crossOriginIsolated)],
          [t('isolation.sharedArrayBuffer'), yes(iso.sharedArrayBuffer)],
          [t('isolation.swControlled'), yes(iso.swControlled)],
          [t('isolation.swVersion'), iso.swVersion ?? t('unknown')],
          [t('isolation.transport'), tr(`isolation.transportMode.${transport}`)],
        ]}
      />

      <Heading>{t('env.title')}</Heading>
      <Facts
        label={t('env.title')}
        rows={[
          [t('env.browser'), `${env.browser}${env.browserVersion ? ` ${env.browserVersion}` : ''}`],
          [t('env.os'), env.os],
          [t('env.platform'), env.platform],
          [t('env.mobile'), yes(env.mobile)],
          [t('env.secureContext'), yes(env.secureContext)],
          [t('env.audioWorklet'), yes(env.audioWorklet)],
          [t('env.webgpu'), yes(env.webgpu)],
          [t('env.memory'), env.deviceMemoryGB === undefined ? t('unknown') : t('env.memoryValue', { gb: env.deviceMemoryGB })],
          [t('env.cores'), String(env.hardwareConcurrency)],
          [t('env.getUserMedia'), yes(env.getUserMedia)],
          [t('env.getDisplayMedia'), yes(env.getDisplayMedia)],
          [t('env.speech.supported'), yes(env.speechRecognition.supported)],
          [t('env.speech.onDevice'), yes(env.speechRecognition.onDevice)],
          [t('env.speech.trackInput'), yes(env.speechRecognition.trackInput)],
          [t('env.speech.phrases'), yes(env.speechRecognition.phrases)],
        ]}
      />

      <Heading>{t('engines.title')}</Heading>
      {engines.length === 0 ? (
        <Text size="sm">{t('engines.none')}</Text>
      ) : (
        <ScrollArea type="auto" offsetScrollbars scrollbars="x">
          <Table withTableBorder withColumnBorders striped aria-label={t('engines.title')} className="dc-diag-engines" miw={720}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th scope="col">{t('engines.col.engine')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.streaming')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.interim')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.diarization')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.trackInput')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.sessions')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.offline')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.platforms')}</Table.Th>
                <Table.Th scope="col">{t('engines.col.languages')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {engines.map((e) => {
                const row = engineRow(e, env, engineConfigs[e.id]);
                const c = row.capability;
                return (
                  <Table.Tr key={e.id}>
                    <Table.Th scope="row">
                      {row.label} <Code>{row.id}</Code>
                    </Table.Th>
                    {c ? (
                      <>
                        <Table.Td>{capabilityLabel(c.streaming)}</Table.Td>
                        <Table.Td>{capabilityLabel(c.interim)}</Table.Td>
                        <Table.Td>{tr(`engines.diarization.${c.diarization}`)}</Table.Td>
                        <Table.Td>{capabilityLabel(c.trackInput)}</Table.Td>
                        <Table.Td>{c.maxConcurrentSessions}</Table.Td>
                        <Table.Td>{capabilityLabel(c.offline)}</Table.Td>
                        <Table.Td>{c.platforms.join(', ')}</Table.Td>
                        <Table.Td>
                          {c.languages === 'dynamic' ? t('engines.languagesDynamic') : t('engines.languagesCount', { count: c.languages.length })}
                        </Table.Td>
                      </>
                    ) : (
                      <Table.Td colSpan={8}>{t('engines.error', { message: row.error ?? '' })}</Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}

      <Heading>{t('storage.title')}</Heading>
      {storage === undefined ? (
        <Text size="sm">{t('loading')}</Text>
      ) : !storage.supported ? (
        <Text size="sm">{t('storage.unsupported')}</Text>
      ) : (
        <Stack gap={6}>
          <Text size="sm">
            {t('storage.usage', { used: formatBytes(storage.usage, lang), quota: formatBytes(storage.quota, lang) })}
          </Text>
          <Progress
            value={usagePercent(storage.usage, storage.quota)}
            aria-label={t('storage.title')}
            size="md"
          />
          <Text size="sm" c="dimmed">
            {storage.persisted === undefined ? t('storage.persistedUnknown') : storage.persisted ? t('storage.persisted') : t('storage.notPersisted')}
          </Text>
          <Group>
            <Button variant="default" size="sm" mih={44} onClick={() => void refreshStorage()}>
              {t('refresh')}
            </Button>
          </Group>
        </Stack>
      )}

      <Heading>{t('models.title')}</Heading>
      {models === undefined ? (
        <Text size="sm">{t('loading')}</Text>
      ) : models === null ? (
        <Text size="sm">{t('models.unavailable')}</Text>
      ) : models.length === 0 ? (
        <Text size="sm">{t('models.none')}</Text>
      ) : (
        <Table withRowBorders aria-label={t('models.title')}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col">{t('models.col.model')}</Table.Th>
              <Table.Th scope="col">{t('models.col.version')}</Table.Th>
              <Table.Th scope="col">{t('models.col.size')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {models.map((m) => (
              <Table.Tr key={`${m.id}@${m.version}`}>
                <Table.Td>{m.id}</Table.Td>
                <Table.Td>{m.version}</Table.Td>
                <Table.Td>{m.bytes > 0 ? formatBytes(m.bytes, lang) : t('unknown')}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}

      <Heading>{t('copy.title')}</Heading>
      <Text size="sm" c="dimmed">
        {t('copy.hint')}
      </Text>
      <Group>
        <Button leftSection={<IconCopy size={16} aria-hidden="true" />} mih={44} onClick={() => void copy()}>
          {t('copy.button')}
        </Button>
      </Group>
      <Text size="sm" role={copyState === 'failed' ? 'alert' : 'status'} aria-live="polite">
        {copyState === 'copied' ? t('copy.done') : copyState === 'failed' ? t('copy.failed') : ''}
      </Text>
      {fallbackJson && (
        <Textarea
          label={t('copy.fallbackLabel')}
          readOnly
          autosize
          minRows={4}
          maxRows={14}
          value={fallbackJson}
          onFocus={(e) => e.currentTarget.select()}
          styles={{ input: { fontFamily: 'ui-monospace, monospace', fontSize: 12 } }}
        />
      )}
    </Stack>
  );
}

import { Alert, Button, Group, Progress, Stack, Text } from '@mantine/core';
import { IconCircleCheck, IconPlayerPlay } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getRuntimeEnv, type Credential } from '@dc/core';
import type { SttEngine } from '@dc/engines';
import { getCredential, settingsStore } from '@dc/store';
import { resolveEngineErrorKey } from '../../lib/engineErrors';
import { LOOPBACK_SAMPLE_RATE, parseWav16, runLoopbackTest, type LoopbackResult } from '../../lib/loopbackTest';
import { useSettings } from '../../state/hooks';
import { supportsLanguage } from './engineInfo';
import { resolveConfig } from './schema';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
const DURATION_MS = 5000;

let clipPromise: Promise<Float32Array> | undefined;
function loadClip(): Promise<Float32Array> {
  clipPromise ??= fetch(new URL('audio/loopback-en.wav', document.baseURI))
    .then((r) => {
      if (!r.ok) throw new Error(`clip ${r.status}`);
      return r.arrayBuffer();
    })
    .then(parseWav16)
    .catch((e) => {
      clipPromise = undefined;
      throw e;
    });
  return clipPromise;
}

/** The language the test speaks: English (the bundled clip), falling back to the engine's first language. */
export function loopbackLanguage(languages: string[] | 'dynamic'): string {
  if (languages === 'dynamic' || supportsLanguage(languages, 'en-US')) return 'en-US';
  return languages[0] ?? 'en-US';
}

/** Engine-card *Test* button: 5 s loopback of the stored credentials against the real service, with latency. */
export function LoopbackTest({ engine }: { engine: SttEngine }) {
  const { t, i18n } = useTranslation('cloud');
  const tr = t as unknown as Tr;
  const stored = useSettings((s) => s.engineConfigs[engine.id]);
  const [phase, setPhase] = useState<'idle' | 'running' | 'done'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<LoopbackResult | undefined>();
  const abort = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (phase !== 'running') return;
    const t0 = performance.now();
    const id = setInterval(() => setElapsed(Math.min(DURATION_MS, performance.now() - t0)), 100);
    return () => clearInterval(id);
  }, [phase]);

  const run = async () => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase('running');
    setElapsed(0);
    setResult(undefined);
    let res: LoopbackResult;
    try {
      const config = resolveConfig(engine.configSchema, settingsStore.getState().engineConfigs[engine.id] ?? stored);
      let credentials: Credential;
      try {
        credentials = (await getCredential(engine.id)) ?? { kind: 'none' };
      } catch {
        res = { ok: false, code: 'vault-locked', message: 'The key vault is locked' };
        setResult(res);
        setPhase('done');
        return;
      }
      const clip = await loadClip();
      const cap = engine.capabilities(getRuntimeEnv(), config);
      res = await runLoopbackTest({
        engine,
        credentials,
        config,
        language: loopbackLanguage(cap.languages),
        clip,
        durationMs: DURATION_MS,
        signal: ctl.signal,
      });
    } catch (e) {
      res = { ok: false, code: 'unknown', message: e instanceof Error ? e.message : String(e) };
    }
    if (ctl.signal.aborted) return;
    setResult(res);
    setPhase('done');
  };

  const seconds = (ms: number) => new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1000);
  const failureText = (r: Extract<LoopbackResult, { ok: false }>) =>
    tr(resolveEngineErrorKey(r.code, engine.id, (k) => i18n.exists(k)), { message: r.message });

  return (
    <Stack gap="sm" role="group" aria-label={t('test.title')}>
      <Group gap="sm" align="center">
        <Button
          variant="default"
          mih={44}
          leftSection={<IconPlayerPlay size={18} aria-hidden="true" />}
          loading={phase === 'running'}
          onClick={() => void run()}
        >
          {t('test.button')}
        </Button>
        <Text size="sm" c="dimmed">
          {t('test.hint')}
        </Text>
      </Group>
      {phase === 'running' && (
        <Stack gap={4}>
          <Progress value={(elapsed / DURATION_MS) * 100} aria-label={t('test.running')} />
          <Text size="sm" role="status">
            {t('test.running')}
          </Text>
        </Stack>
      )}
      {phase === 'done' && result?.ok && (
        <Alert color="green" variant="light" icon={<IconCircleCheck aria-hidden="true" />} role="status" title={t('test.okTitle')}>
          <Stack gap={2}>
            <Text size="sm">{t('test.connected', { seconds: seconds(result.connectMs) })}</Text>
            <Text size="sm">
              {result.firstTextMs !== undefined
                ? t('test.firstText', { seconds: seconds(result.firstTextMs) })
                : t('test.noText')}
            </Text>
            {result.transcript !== '' && <Text size="sm" fs="italic">“{result.transcript}”</Text>}
          </Stack>
        </Alert>
      )}
      {phase === 'done' && result && !result.ok && (
        <Alert color="red" variant="light" role="alert" title={t('test.failTitle')}>
          {failureText(result)}
        </Alert>
      )}
    </Stack>
  );
}

export { LOOPBACK_SAMPLE_RATE };

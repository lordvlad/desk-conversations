import { useMemo, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Group, Modal, Stack, Text, Title } from '@mantine/core';
import { IconDownload, IconRefresh } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { SpeakerInfo } from '@dc/analysis';
import { ScreenShell } from '../../lib/ScreenShell';
import { downloadFile } from '../../lib/download';
import { getSpeakerRuntime, useSpeakerState } from '../speakers/api';
import { CONFUSABLE_COS } from './constants';
import { confusablePairs } from './heat';
import { Matrix } from './Matrix';
import { useThresholds } from './settings';
import { TimelineChart } from './TimelineChart';
import { useNameOf } from './useNameOf';
import './attribution.css';

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="dc-attr-section">
      <Title order={2} size="h4" id={id}>
        {title}
      </Title>
      {children}
    </section>
  );
}

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

function ModelsBlock() {
  const { t } = useTranslation('attribution');
  const models = useSpeakerState((s) => s.models);
  return (
    <Stack gap="xs">
      <dl className="dc-attr-dl">
        <dt>{t('debug.models.status')}</dt>
        <dd role="status">
          {t(`debug.models.state.${models.status}`)}
          {models.status === 'loading' ? ` · ${Math.round(models.progress * 100)} %` : ''}
        </dd>
        <dt>{t('debug.models.embedder')}</dt>
        <dd>{models.embedder ?? '–'}</dd>
        <dt>{t('debug.models.provider')}</dt>
        <dd>{models.provider ?? '–'}</dd>
      </dl>
      {models.error ? (
        <Alert color="red" role="alert">
          {models.error}
        </Alert>
      ) : null}
    </Stack>
  );
}

function MetricsBlock({ nameOf }: { nameOf: (id: string) => string }) {
  const { t, i18n } = useTranslation('attribution');
  const m = useSpeakerState((s) => s.metrics);
  const pct = (v: number): string => new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 }).format(v);
  return (
    <dl className="dc-attr-dl">
      <dt>{t('debug.metrics.lowRate')}</dt>
      <dd>{pct(m.lowRate)}</dd>
      <dt>{t('debug.metrics.windowSize')}</dt>
      <dd>{m.windowSize}</dd>
      <dt>{t('debug.metrics.confusedPairs')}</dt>
      <dd>
        {m.confusedPairs.length === 0
          ? t('debug.none')
          : m.confusedPairs.map((p) => `${nameOf(p.a)} ↔ ${nameOf(p.b)} ×${p.count}`).join(', ')}
      </dd>
      <dt>{t('debug.metrics.corrections')}</dt>
      <dd>{m.corrections}</dd>
      <dt>{t('debug.metrics.clusterSpeech')}</dt>
      <dd>
        {m.clusterSpeech.length === 0 ? t('debug.none') : m.clusterSpeech.map((c) => `${nameOf(c.speakerId)} ${seconds(c.ms)} s`).join(', ')}
      </dd>
      <dt>{t('debug.metrics.lastRound')}</dt>
      <dd>
        {m.lowRateBefore === undefined
          ? t('debug.metrics.noRound')
          : t('debug.metrics.beforeAfter', { before: pct(m.lowRateBefore), after: m.lowRateAfter === undefined ? '…' : pct(m.lowRateAfter) })}
      </dd>
      <dt>{t('debug.metrics.helped')}</dt>
      <dd>{m.lastRoundHelped === undefined ? t('debug.metrics.notMeasured') : m.lastRoundHelped ? t('inspector.yes') : t('inspector.no')}</dd>
    </dl>
  );
}

function SpeakersTable({ speakers, nameOf }: { speakers: readonly SpeakerInfo[]; nameOf: (id: string) => string }) {
  const { t } = useTranslation('attribution');
  if (speakers.length === 0) return <p className="dc-attr-empty">{t('debug.speakers.empty')}</p>;
  return (
    <div className="dc-attr-scroll" role="region" aria-label={t('debug.speakers.title')} tabIndex={0}>
      <table className="dc-attr-table">
        <thead>
          <tr>
            <th scope="col">{t('debug.speakers.name')}</th>
            <th scope="col">{t('debug.speakers.kind')}</th>
            <th scope="col">{t('debug.speakers.ordinal')}</th>
            <th scope="col">{t('debug.speakers.speech')}</th>
            <th scope="col">{t('debug.speakers.windows')}</th>
            <th scope="col">{t('debug.speakers.segments')}</th>
            <th scope="col">{t('debug.speakers.tau')}</th>
          </tr>
        </thead>
        <tbody>
          {speakers.map((s) => (
            <tr key={s.id}>
              <th scope="row">{nameOf(s.id)}</th>
              <td>{t(`debug.speakers.kinds.${s.kind}`)}</td>
              <td>{s.ordinal ?? '–'}</td>
              <td className="dc-attr-num">{seconds(s.speechMs)} s</td>
              <td className="dc-attr-num">{s.windows}</td>
              <td className="dc-attr-num">{s.segments}</td>
              <td className="dc-attr-num">{s.tauAccept.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "Retrain now…": picks the speakers for a quick round. */
function RetrainPicker({ opened, onClose, speakers, nameOf }: { opened: boolean; onClose(): void; speakers: readonly SpeakerInfo[]; nameOf: (id: string) => string }) {
  const { t } = useTranslation('attribution');
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <Modal opened={opened} onClose={onClose} title={t('debug.retrain.title')} centered size="sm" trapFocus returnFocus>
      <Stack gap="sm">
        <Text size="sm">{t('debug.retrain.hint')}</Text>
        <Checkbox.Group value={chosen} onChange={setChosen} label={t('debug.retrain.who')}>
          <Stack gap="xs" mt="xs">
            {speakers.map((s) => (
              <Checkbox key={s.id} value={s.id} label={nameOf(s.id)} styles={{ root: { minHeight: 44, display: 'flex', alignItems: 'center' } }} />
            ))}
          </Stack>
        </Checkbox.Group>
        <Group justify="flex-end" gap="sm">
          <Button variant="default" mih={44} onClick={onClose}>
            {t('debug.retrain.cancel')}
          </Button>
          <Button
            mih={44}
            disabled={chosen.length === 0}
            onClick={() => {
              getSpeakerRuntime()?.startQuickRound(chosen);
              setChosen([]);
              onClose();
            }}
          >
            {t('debug.retrain.start')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Session debug panel (§5.5): certainty timeline, matrices, rolling metrics, model status, speakers, JSON export. */
export function DebugPanel() {
  const { t } = useTranslation('attribution');
  const sessionId = useSpeakerState((s) => s.sessionId);
  const rev = useSpeakerState((s) => s.rev);
  const timeline = useSpeakerState((s) => s.timeline);
  const speakers = useSpeakerState((s) => s.speakers);
  const roundActive = useSpeakerState((s) => s.quickRound.active);
  const thresholds = useThresholds();
  const nameOf = useNameOf();
  const [includeText, setIncludeText] = useState(false);
  const [retrainOpen, setRetrainOpen] = useState(false);
  const [error, setError] = useState<string>();

  const runtime = sessionId ? getSpeakerRuntime() : undefined;
  // the matrices change slowly; `rev` is the runtime's "matrices may have changed" counter
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const snapshot = useMemo(() => runtime?.fusion.debugSnapshot(), [runtime, rev]);

  const speakerAxis = useMemo(() => (snapshot?.speakers ?? []).map((s) => ({ id: s.id, label: nameOf(s.id) })), [snapshot, nameOf]);
  const labelAxis = useMemo(() => (snapshot?.cooc.labels ?? []).map((l) => ({ id: l, label: l })), [snapshot]);
  const confusable = useMemo(() => {
    const set = new Set<string>();
    if (!snapshot) return set;
    const ids = snapshot.speakers.map((s) => s.id);
    for (const p of confusablePairs(snapshot.centroidCos, ids, CONFUSABLE_COS)) {
      set.add(`${p.a}|${p.b}`);
      set.add(`${p.b}|${p.a}`);
    }
    return set;
  }, [snapshot]);

  const exportJson = () => {
    if (!runtime) return;
    try {
      setError(undefined);
      const data = runtime.exportDebug(includeText);
      downloadFile({
        filename: `attribution-debug-${data.sessionId}.json`,
        mime: 'application/json',
        content: JSON.stringify(data, null, 2),
      });
    } catch (e) {
      setError(t('debug.export.failed', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  return (
    <ScreenShell title={t('debug.title')} backTo={sessionId ? '/live' : '/'} size="md">
      <Stack gap="xl">
        <Text c="dimmed">{sessionId ? t('debug.intro') : t('debug.noSession')}</Text>
        {error ? (
          <Alert color="red" role="alert" withCloseButton onClose={() => setError(undefined)}>
            {error}
          </Alert>
        ) : null}

        <Section id="dc-attr-models" title={t('debug.models.title')}>
          <ModelsBlock />
        </Section>

        <Section id="dc-attr-timeline" title={t('debug.timeline.title')}>
          <TimelineChart points={timeline} thresholds={thresholds} />
        </Section>

        <Section id="dc-attr-metrics" title={t('debug.metrics.title')}>
          <MetricsBlock nameOf={nameOf} />
          <Group mt="sm">
            <Button
              variant="default"
              mih={44}
              leftSection={<IconRefresh size={18} aria-hidden="true" />}
              disabled={!runtime || roundActive || speakers.length === 0}
              onClick={() => setRetrainOpen(true)}
            >
              {t('debug.retrain.open')}
            </Button>
          </Group>
        </Section>

        <Section id="dc-attr-cooc" title={t('debug.cooc.title')}>
          <Text size="sm" c="dimmed" mb="xs">
            {t('debug.cooc.hint')}
          </Text>
          <Matrix
            caption={t('debug.cooc.title')}
            rows={labelAxis}
            cols={speakerAxis}
            value={(label, speaker) => snapshot?.cooc.p[label]?.[speaker]}
            detail={(label, speaker) => {
              const mass = snapshot?.cooc.mass[label]?.[speaker];
              return mass === undefined ? undefined : t('debug.cooc.mass', { mass: mass.toFixed(2) });
            }}
          />
        </Section>

        <Section id="dc-attr-cos" title={t('debug.cos.title')}>
          <Text size="sm" c="dimmed" mb="xs">
            {t('debug.cos.hint', { threshold: CONFUSABLE_COS.toFixed(2) })}
          </Text>
          <Matrix
            caption={t('debug.cos.title')}
            rows={speakerAxis}
            cols={speakerAxis}
            value={(a, b) => snapshot?.centroidCos[a]?.[b]}
            highlight={(a, b) => confusable.has(`${a}|${b}`)}
            min={0}
            max={1}
          />
        </Section>

        <Section id="dc-attr-speakers" title={t('debug.speakers.title')}>
          <SpeakersTable speakers={speakers} nameOf={nameOf} />
          {snapshot ? (
            <Text size="sm" c="dimmed" mt="xs">
              {t('debug.speakers.pending', { count: snapshot.pendingWindows })}
            </Text>
          ) : null}
        </Section>

        <Section id="dc-attr-export" title={t('debug.export.title')}>
          <Stack gap="sm">
            <Text size="sm">{t('debug.export.hint')}</Text>
            <Checkbox
              checked={includeText}
              onChange={(e) => setIncludeText(e.currentTarget.checked)}
              label={t('debug.export.includeText')}
              description={t('debug.export.includeTextHint')}
              styles={{ root: { minHeight: 44 } }}
            />
            <Group>
              <Button mih={44} leftSection={<IconDownload size={18} aria-hidden="true" />} disabled={!runtime} onClick={exportJson}>
                {t('debug.export.button')}
              </Button>
            </Group>
          </Stack>
        </Section>
      </Stack>
      <RetrainPicker opened={retrainOpen} onClose={() => setRetrainOpen(false)} speakers={speakers} nameOf={nameOf} />
    </ScreenShell>
  );
}

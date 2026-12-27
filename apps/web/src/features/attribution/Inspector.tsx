import { useMemo } from 'react';
import { Badge, Drawer, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { CertaintyState, SegmentDebug } from '@dc/analysis';
import { transcriptStore } from '@dc/store';
import { getSpeakerRuntime, useSpeakerState } from '../speakers/api';
import { segmentCertainty } from './certaintyView';
import { formatNats, formatSeconds, inspectorRows, windowCosines, type InspectorRow } from './inspect';
import { useThresholds } from './settings';
import { closeInspector, inspectorStore } from './stores';
import { useNameOf } from './useNameOf';
import './attribution.css';

const STATE_COLOR: Record<CertaintyState, string> = { confident: 'green', uncertain: 'yellow', low: 'red' };

function EvidenceTable({ row }: { row: InspectorRow }) {
  const { t } = useTranslation('attribution');
  const e = row.evidence;
  const terms = row.terms;
  const lines: { key: string; label: string; value: string; nats?: number }[] = [];
  if (e.source === 'exact') lines.push({ key: 'exact', label: t('inspector.evidence.exact'), value: '1.00' });
  if (e.profileCos !== undefined) lines.push({ key: 'profile', label: t('inspector.evidence.profileCos'), value: e.profileCos.toFixed(3), ...(terms ? { nats: terms.profile } : {}) });
  if (e.clusterDist !== undefined) lines.push({ key: 'cluster', label: t('inspector.evidence.clusterDist'), value: e.clusterDist.toFixed(3) });
  if (e.providerLabel !== undefined || e.providerMapP !== undefined) {
    const label = e.providerLabel !== undefined ? `“${e.providerLabel}”` : '';
    const p = e.providerMapP !== undefined ? `P ${e.providerMapP.toFixed(2)}` : '';
    lines.push({ key: 'provider', label: t('inspector.evidence.provider'), value: [label, p].filter(Boolean).join(' · '), ...(terms ? { nats: terms.provider } : {}) });
  }
  if (e.continuity !== undefined) lines.push({ key: 'continuity', label: t('inspector.evidence.continuity'), value: e.continuity.toFixed(2), ...(terms ? { nats: terms.continuity } : {}) });
  lines.push({ key: 'windows', label: t('inspector.evidence.windows'), value: String(e.windows) });
  if (terms) lines.push({ key: 'prior', label: t('inspector.evidence.prior'), value: '', nats: terms.prior });
  return (
    <table className="dc-attr-table">
      <thead>
        <tr>
          <th scope="col">{t('inspector.evidence.term')}</th>
          <th scope="col">{t('inspector.evidence.value')}</th>
          {terms ? <th scope="col">{t('inspector.evidence.nats')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.key}>
            <th scope="row">{l.label}</th>
            <td>{l.value}</td>
            {terms ? <td className="dc-attr-num">{l.nats !== undefined ? formatNats(l.nats) : ''}</td> : null}
          </tr>
        ))}
      </tbody>
      {terms ? (
        <tfoot>
          <tr>
            <th scope="row">{t('inspector.evidence.total')}</th>
            <td />
            <td className="dc-attr-num">{formatNats(terms.total)}</td>
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}

function Windows({ debug, nameOf }: { debug: SegmentDebug; nameOf: (id: string) => string }) {
  const { t } = useTranslation('attribution');
  if (debug.windows.length === 0) {
    return <Text size="sm">{t('inspector.noWindows')}</Text>;
  }
  return (
    <table className="dc-attr-table">
      <thead>
        <tr>
          <th scope="col">{t('inspector.windows.span')}</th>
          <th scope="col">{t('inspector.windows.cosines')}</th>
        </tr>
      </thead>
      <tbody>
        {debug.windows.map((w) => (
          <tr key={w.id}>
            <th scope="row">
              {formatSeconds(w.t0)}–{formatSeconds(w.t1)}
              {w.short ? ` (${t('inspector.windows.short')})` : ''}
            </th>
            <td>
              {windowCosines(w)
                .map((c) => `${nameOf(c.speakerId)} ${c.cos.toFixed(2)}`)
                .join(' · ')}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Why this speaker?" (§5.5 per-bubble inspector): candidates with probability bars, evidence, log-likelihood terms, windows, thresholds. */
export function Inspector() {
  const { t } = useTranslation('attribution');
  const id = useStore(inspectorStore, (s) => s.segmentId);
  const segment = useStore(transcriptStore, (s) => (id ? s.segments[id] : undefined));
  const rev = useSpeakerState((s) => s.rev);
  const nameOf = useNameOf();
  const settingsThresholds = useThresholds();
  // the debug record changes with the segment (re-attribution) and with the runtime's revision
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debug = useMemo(() => (id ? getSpeakerRuntime()?.segmentDebug(id) : undefined), [id, rev, segment]);

  const thresholds = debug?.thresholds ?? settingsThresholds;
  const state: CertaintyState | undefined = segment ? (debug?.state ?? segmentCertainty(segment, thresholds)) : undefined;
  const rows = segment ? inspectorRows(segment, debug) : [];

  return (
    <Drawer
      opened={segment !== undefined}
      onClose={closeInspector}
      position="right"
      size="min(560px, 100%)"
      title={t('inspector.title')}
      trapFocus
      returnFocus
      padding="md"
    >
      {segment && state ? (
        <Stack gap="md" className="dc-attr-inspector">
          <Text size="sm" c="dimmed" lineClamp={3}>
            {segment.text}
          </Text>

          <section aria-labelledby="dc-insp-summary">
            <h3 id="dc-insp-summary" className="dc-attr-h">
              {t('inspector.summary')}
            </h3>
            <dl className="dc-attr-dl">
              <dt>{t('inspector.state')}</dt>
              <dd>
                <Badge color={STATE_COLOR[state]} variant="light" size="lg" tt="none">
                  {t(`state.${state}`)}
                </Badge>
              </dd>
              <dt>{t('inspector.kind')}</dt>
              <dd>{t(`kind.${debug?.kind ?? segment.attribution}`)}</dd>
              <dt>{t('inspector.p1')}</dt>
              <dd>
                {segment.p1.toFixed(2)} · {t('inspector.margin')} {segment.margin.toFixed(2)}
              </dd>
              {debug ? (
                <>
                  <dt>{t('inspector.windowsUsed')}</dt>
                  <dd>
                    {debug.windows.length} · {t('inspector.nEff', { n: debug.nEff.toFixed(1), temper: debug.temper.toFixed(2) })}
                  </dd>
                  {debug.providerLabel !== undefined ? (
                    <>
                      <dt>{t('inspector.providerLabel')}</dt>
                      <dd>“{debug.providerLabel}”</dd>
                    </>
                  ) : null}
                  {debug.continuityFrom !== undefined ? (
                    <>
                      <dt>{t('inspector.continuityFrom')}</dt>
                      <dd>
                        {nameOf(debug.continuityFrom)}
                        {debug.gapMs !== undefined ? ` · ${t('inspector.gap', { s: (debug.gapMs / 1000).toFixed(1) })}` : ''}
                      </dd>
                    </>
                  ) : null}
                  <dt>{t('inspector.learned')}</dt>
                  <dd>{debug.manual ? t('inspector.learnedManual') : debug.learned ? t('inspector.yes') : t('inspector.no')}</dd>
                </>
              ) : null}
              <dt>{t('inspector.thresholds')}</dt>
              <dd>
                {t('inspector.thresholdsText', {
                  confidentP1: thresholds.confidentP1.toFixed(2),
                  confidentMargin: thresholds.confidentMargin.toFixed(2),
                  lowP1: thresholds.lowP1.toFixed(2),
                })}
              </dd>
            </dl>
            {debug ? null : (
              <Text size="sm" role="status" mt="xs">
                {t('inspector.noDebug')}
              </Text>
            )}
          </section>

          <section aria-labelledby="dc-insp-cands">
            <h3 id="dc-insp-cands" className="dc-attr-h">
              {t('inspector.candidates')}
            </h3>
            {rows.length === 0 ? (
              <Text size="sm">{t('inspector.noCandidates')}</Text>
            ) : (
              <ol className="dc-attr-cands">
                {rows.map((row) => {
                  const pct = Math.round(row.p * 100);
                  return (
                    <li key={row.speakerId}>
                      <div className="dc-attr-cand-head">
                        <strong>{nameOf(row.speakerId)}</strong>
                        <span className="dc-attr-num">{pct} %</span>
                      </div>
                      <div className="dc-attr-bar" role="img" aria-label={t('inspector.barAria', { name: nameOf(row.speakerId), pct })}>
                        <div className="dc-attr-bar-fill" style={{ width: `${Math.max(0, Math.min(100, row.p * 100))}%` }} />
                      </div>
                      <EvidenceTable row={row} />
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          {debug ? (
            <section aria-labelledby="dc-insp-windows">
              <h3 id="dc-insp-windows" className="dc-attr-h">
                {t('inspector.windowsTitle')}
              </h3>
              <Windows debug={debug} nameOf={nameOf} />
            </section>
          ) : null}
        </Stack>
      ) : null}
    </Drawer>
  );
}

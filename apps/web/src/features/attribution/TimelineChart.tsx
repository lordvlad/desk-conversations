import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { CertaintyState, CertaintyThresholds } from '@dc/analysis';
import type { TimelinePoint } from '../speakers/api';
import { SHAPE_OF_STATE, stateCounts, timelineGeometry, type DotShape } from './timeline';

const STATES: CertaintyState[] = ['confident', 'uncertain', 'low'];
const Y_TICKS = [0, 0.5, 1];

function Marker({ shape, x, y, r, final, state }: { shape: DotShape; x: number; y: number; r: number; final: boolean; state: CertaintyState }) {
  const common = { className: 'dc-attr-dot', 'data-state': state, 'data-final': final ? 'true' : 'false' } as const;
  if (shape === 'circle') return <circle {...common} cx={x} cy={y} r={r} />;
  if (shape === 'diamond') return <polygon {...common} points={`${x},${y - r * 1.3} ${x + r * 1.3},${y} ${x},${y + r * 1.3} ${x - r * 1.3},${y}`} />;
  return <path {...common} d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`} />;
}

/** Live certainty timeline (§5.5): p1 and margin per segment, threshold lines, state-coded markers (shape + colour). */
export function TimelineChart({ points, thresholds }: { points: readonly TimelinePoint[]; thresholds: CertaintyThresholds }) {
  const { t } = useTranslation('attribution');
  const titleId = useId();
  const geo = useMemo(() => timelineGeometry(points, thresholds), [points, thresholds]);
  const counts = useMemo(() => stateCounts(points), [points]);
  const { box } = geo;
  const last = points[points.length - 1];
  const recent = points.slice(-30).reverse();

  return (
    <div className="dc-attr-chart">
      <svg viewBox={`0 0 ${box.width} ${box.height}`} role="img" aria-labelledby={titleId} className="dc-attr-svg">
        <title id={titleId}>
          {t('debug.timeline.summary', { count: points.length, confident: counts.confident, uncertain: counts.uncertain, low: counts.low })}
          {last ? ` ${t('debug.timeline.last', { state: t(`state.${last.state}`), p1: last.p1.toFixed(2), margin: last.margin.toFixed(2) })}` : ''}
        </title>
        {Y_TICKS.map((v) => {
          const y = box.padTop + (1 - v) * (box.height - box.padTop - box.padBottom);
          return (
            <g key={v}>
              <line className="dc-attr-grid" x1={box.padLeft} x2={box.width - box.padRight} y1={y} y2={y} />
              <text className="dc-attr-axis" x={box.padLeft - 6} y={y + 4} textAnchor="end">
                {v.toFixed(1)}
              </text>
            </g>
          );
        })}
        <g className="dc-attr-threshold">
          <line data-kind="confidentP1" x1={box.padLeft} x2={box.width - box.padRight} y1={geo.lines.confidentP1} y2={geo.lines.confidentP1} />
          <line data-kind="lowP1" x1={box.padLeft} x2={box.width - box.padRight} y1={geo.lines.lowP1} y2={geo.lines.lowP1} />
          <line data-kind="margin" x1={box.padLeft} x2={box.width - box.padRight} y1={geo.lines.confidentMargin} y2={geo.lines.confidentMargin} />
        </g>
        {geo.marginPath ? <path className="dc-attr-line dc-attr-line-margin" d={geo.marginPath} /> : null}
        {geo.p1Path ? <path className="dc-attr-line dc-attr-line-p1" d={geo.p1Path} /> : null}
        {geo.dots.map((d, i) => (
          <Marker key={`${d.id}:${i}`} shape={d.shape} x={d.x} y={d.y} r={d.final ? 3.5 : 2.5} final={d.final} state={d.state} />
        ))}
      </svg>

      <ul className="dc-attr-legend" aria-label={t('debug.timeline.legend')}>
        <li>
          <span className="dc-attr-swatch dc-attr-swatch-p1" aria-hidden="true" /> {t('debug.timeline.p1')}
        </li>
        <li>
          <span className="dc-attr-swatch dc-attr-swatch-margin" aria-hidden="true" /> {t('debug.timeline.margin')}
        </li>
        {STATES.map((s) => (
          <li key={s}>
            <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true">
              <Marker shape={SHAPE_OF_STATE[s]} x={0} y={0} r={3.5} final state={s} />
            </svg>{' '}
            {t(`state.${s}`)} ({counts[s]})
          </li>
        ))}
        <li>
          <span className="dc-attr-swatch dc-attr-swatch-line" aria-hidden="true" /> {t('debug.timeline.thresholds')}
        </li>
      </ul>

      <details className="dc-attr-details">
        <summary>{t('debug.timeline.values')}</summary>
        {recent.length === 0 ? (
          <p className="dc-attr-empty">{t('debug.timeline.empty')}</p>
        ) : (
          <div className="dc-attr-scroll" role="region" aria-label={t('debug.timeline.values')} tabIndex={0}>
            <table className="dc-attr-table">
              <thead>
                <tr>
                  <th scope="col">{t('debug.timeline.p1')}</th>
                  <th scope="col">{t('debug.timeline.margin')}</th>
                  <th scope="col">{t('debug.timeline.state')}</th>
                  <th scope="col">{t('debug.timeline.final')}</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((p, i) => (
                  <tr key={`${p.segmentId}:${i}`}>
                    <td>{p.p1.toFixed(2)}</td>
                    <td>{p.margin.toFixed(2)}</td>
                    <td>{t(`state.${p.state}`)}</td>
                    <td>{p.final ? t('inspector.yes') : t('inspector.no')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}

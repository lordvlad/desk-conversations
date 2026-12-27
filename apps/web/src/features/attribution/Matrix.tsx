import { useTranslation } from 'react-i18next';
import { heatColor } from './heat';

export type MatrixAxis = { id: string; label: string };

export type MatrixProps = {
  /** accessible name of the scrollable region (also the table caption for screen readers) */
  caption: string;
  rows: readonly MatrixAxis[];
  cols: readonly MatrixAxis[];
  value(row: string, col: string): number | undefined;
  /** tooltip / extra text for a cell (e.g. the raw co-occurrence mass) */
  detail?(row: string, col: string): string | undefined;
  /** cells to mark as confusable: outlined and marked with ≈ (not colour-only) */
  highlight?(row: string, col: string): boolean;
  min?: number;
  max?: number;
  digits?: number;
};

/** Heat-coloured numeric table; the number is always printed, the colour is only a visual aid. */
export function Matrix({ caption, rows, cols, value, detail, highlight, min = 0, max = 1, digits = 2 }: MatrixProps) {
  const { t } = useTranslation('attribution');
  if (rows.length === 0 || cols.length === 0) {
    return (
      <p className="dc-attr-empty" role="status">
        {t('debug.matrixEmpty')}
      </p>
    );
  }
  return (
    <div className="dc-attr-scroll" role="region" aria-label={caption} tabIndex={0}>
      <table className="dc-attr-matrix">
        <caption className="dc-sr-only">{caption}</caption>
        <thead>
          <tr>
            <td />
            {cols.map((c) => (
              <th key={c.id} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.label}</th>
              {cols.map((c) => {
                const v = value(r.id, c.id);
                const marked = highlight?.(r.id, c.id) === true;
                const heat = v === undefined ? undefined : heatColor(v, min, max);
                const info = detail?.(r.id, c.id);
                return (
                  <td
                    key={c.id}
                    className="dc-attr-cell"
                    data-marked={marked ? 'true' : undefined}
                    style={heat ? { background: heat.background, color: heat.color } : undefined}
                    title={info}
                  >
                    {v === undefined ? '–' : v.toFixed(digits)}
                    {marked ? (
                      <>
                        <span aria-hidden="true"> ≈</span>
                        <span className="dc-sr-only"> {t('debug.confusable')}</span>
                      </>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

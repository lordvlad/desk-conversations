import type { TFunction } from 'i18next';
import { exportSession, type ExportFormat, type SessionBundle } from '@dc/store';
import { downloadFile } from './download';
import { exportLabels } from './exportLabels';

/** Renders `bundle` in `format` with localized headers and saves it as a download. Returns the file name. */
export function exportAndDownload(
  bundle: SessionBundle,
  format: ExportFormat,
  locale: string,
  t: TFunction<'export'>,
): string {
  const file = exportSession(bundle, format, { locale, labels: exportLabels(t) });
  downloadFile(file);
  return file.filename;
}

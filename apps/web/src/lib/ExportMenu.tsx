import { ActionIcon, Button, Menu } from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EXPORT_FORMATS, type ExportFormat, type SessionBundle } from '@dc/store';
import { exportAndDownload } from './exportFlow';

export type ExportMenuProps = {
  /** resolves the data to export when a format is picked (lazy: lists don't load every transcript) */
  getBundle: () => Promise<SessionBundle | undefined> | SessionBundle | undefined;
  /** what is exported (the session title); used in the accessible name of icon buttons */
  subject: string;
  variant?: 'button' | 'icon';
  onError?: (message: string) => void;
  onExported?: (filename: string) => void;
};

const itemStyles = { item: { minHeight: 44 } };

/** Format picker (TXT / Markdown / SRT / WebVTT / JSON) that downloads the chosen export. */
export function ExportMenu({ getBundle, subject, variant = 'button', onError, onExported }: ExportMenuProps) {
  const { t, i18n } = useTranslation('export');
  const [busy, setBusy] = useState(false);

  const run = async (format: ExportFormat) => {
    setBusy(true);
    try {
      const bundle = await getBundle();
      if (!bundle) throw new Error(t('missing'));
      // evaluate first: `onExported?.(expr)` would skip `expr` entirely when no callback is given
      const filename = exportAndDownload(bundle, format, i18n.language, t);
      onExported?.(filename);
    } catch (e) {
      onError?.(t('failed', { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu position="bottom-end" withinPortal styles={itemStyles}>
      <Menu.Target>
        {variant === 'icon' ? (
          <ActionIcon
            variant="default"
            size={44}
            radius="md"
            loading={busy}
            aria-label={t('aria', { title: subject })}
            title={t('title')}
          >
            <IconDownload size={20} aria-hidden />
          </ActionIcon>
        ) : (
          <Button variant="default" size="md" miw={44} mih={44} loading={busy} leftSection={<IconDownload size={18} aria-hidden />}>
            {t('title')}
          </Button>
        )}
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{t('format')}</Menu.Label>
        {EXPORT_FORMATS.map((f) => (
          <Menu.Item key={f.id} onClick={() => void run(f.id)}>
            {t(`formats.${f.id}`)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

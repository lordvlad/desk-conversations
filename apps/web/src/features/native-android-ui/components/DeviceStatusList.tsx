import { Stack, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { useDeviceInfo } from '../hooks';
import { statusRows, type StatusValue } from '../deviceStatus';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Read-only device facts as an accessible definition list. */
export function DeviceStatusList() {
  const { t, i18n } = useTranslation('android');
  const tr = t as unknown as Tr;
  const info = useDeviceInfo();

  const text = (v: StatusValue): string => {
    switch (v.kind) {
      case 'number':
        return new Intl.NumberFormat(i18n.language).format(v.value);
      case 'bool':
        return v.value ? tr('status.yes') : tr('status.no');
      case 'unknown':
        return tr('status.unknown');
    }
  };

  return (
    <Stack gap="sm" component="section" aria-labelledby="dc-android-status-title">
      <Title order={3} size="h4" id="dc-android-status-title">
        {t('status.title')}
      </Title>
      {info === undefined ? (
        <p className="dc-android-muted" role="status">
          {t('status.loading')}
        </p>
      ) : (
        <dl className="dc-android-dl">
          {statusRows(info).map((row) => (
            <div key={row.id} className="dc-android-dl-row" data-state={row.value.kind === 'bool' ? String(row.value.value) : row.value.kind}>
              <dt>{tr(`status.${row.id}`)}</dt>
              <dd>{text(row.value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Stack>
  );
}

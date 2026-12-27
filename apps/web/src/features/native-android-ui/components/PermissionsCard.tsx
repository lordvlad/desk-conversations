import { Paper, Stack, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { useAndroidSwitches } from '../hooks';
import { permissionsCardItems } from '../permissions';
import { usePermissions } from '../usePermissions';
import { PermissionRow } from './PermissionRow';
import '../native-android-ui.css';

/** Home action (order 5): shown only while a permission is missing; hides itself once everything is granted. */
export function PermissionsCard() {
  const { t } = useTranslation('android');
  const { foregroundService } = useAndroidSwitches();
  const perms = usePermissions();
  const items = permissionsCardItems(perms.snapshot, foregroundService);
  if (items.length === 0) return null;

  return (
    <Paper withBorder radius="md" p="md" component="section" aria-labelledby="dc-android-perms-title" className="dc-android-card">
      <Stack gap="md">
        <div>
          <Title order={2} size="h4" id="dc-android-perms-title">
            {t('permissions.title')}
          </Title>
          <Text size="sm" c="dimmed">
            {t('permissions.intro')}
          </Text>
        </div>
        {items.map((view) => (
          <PermissionRow
            key={view.id}
            view={view}
            failed={perms.failed.has(view.id)}
            onAllow={() => perms.request(view.id)}
            onOpenSettings={() => perms.openSettings()}
          />
        ))}
      </Stack>
    </Paper>
  );
}

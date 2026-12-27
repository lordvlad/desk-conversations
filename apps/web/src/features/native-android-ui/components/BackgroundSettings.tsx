import { Stack, Switch, Text, Title } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { settingsStore } from '@dc/store';
import { useAndroidSwitches } from '../hooks';
import { EXTRA_FOREGROUND_SERVICE, EXTRA_KEEP_SCREEN_ON } from '../native';
import { notificationSettingsView } from '../permissions';
import { usePermissions } from '../usePermissions';
import { PermissionRow } from './PermissionRow';

/** Keep-running (foreground service) and keep-screen-on switches; enabling the first one explains the notification permission. */
export function BackgroundSettings() {
  const { t } = useTranslation('android');
  const { foregroundService, keepScreenOn } = useAndroidSwitches();
  const perms = usePermissions(['notifications']);
  const note = notificationSettingsView(perms.snapshot.notifications, foregroundService);

  return (
    <Stack gap="md" component="section" aria-labelledby="dc-android-bg-title">
      <Title order={3} size="h4" id="dc-android-bg-title">
        {t('settings.background.title')}
      </Title>
      <Switch
        label={t('settings.keepRunning.label')}
        description={t('settings.keepRunning.hint')}
        checked={foregroundService}
        onChange={(e) => settingsStore.getState().setExtra(EXTRA_FOREGROUND_SERVICE, e.currentTarget.checked)}
      />
      {note?.kind === 'view' && (
        <PermissionRow
          view={note.view}
          failed={perms.failed.has('notifications')}
          onAllow={() => perms.request('notifications')}
          onOpenSettings={() => perms.openSettings()}
        />
      )}
      {note?.kind === 'granted' && (
        <Text size="sm" c="dimmed" role="status">
          {t('settings.notificationState.granted')}
        </Text>
      )}
      <Switch
        label={t('settings.keepScreenOn.label')}
        description={t('settings.keepScreenOn.hint')}
        checked={keepScreenOn}
        onChange={(e) => settingsStore.getState().setExtra(EXTRA_KEEP_SCREEN_ON, e.currentTarget.checked)}
      />
    </Stack>
  );
}

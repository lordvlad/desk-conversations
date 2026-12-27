import { Divider, Stack } from '@mantine/core';
import { BackgroundSettings } from './BackgroundSettings';
import { DeviceStatusList } from './DeviceStatusList';
import { ModelManager } from './ModelManager';
import { SpeechPackSettings } from './SpeechPackSettings';
import '../native-android-ui.css';

/** Settings → Android. */
export function AndroidSettings() {
  return (
    <Stack gap="xl" className="dc-android">
      <BackgroundSettings />
      <Divider />
      <ModelManager />
      <Divider />
      <SpeechPackSettings />
      <Divider />
      <DeviceStatusList />
    </Stack>
  );
}

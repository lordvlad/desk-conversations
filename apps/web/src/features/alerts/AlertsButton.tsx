import { useState } from 'react';
import { Anchor, Button, Popover, Stack, Switch, Text } from '@mantine/core';
import { IconBellRinging } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { navigate } from '../../ext/router';
import { SoundStatusLine } from './AlertsSettings';
import { setNameConfig, setSoundConfig, useNameConfig, useSoundConfig } from './config';
import { nameEntries } from './nameAlerts';

/** Bottom-bar button with the two master switches, so alerts can be toggled without leaving the live view. */
export function AlertsButton() {
  const { t } = useTranslation('alerts');
  const name = useNameConfig();
  const sound = useSoundConfig();
  const [open, setOpen] = useState(false);
  const hasName = nameEntries(name).length > 0;
  const active = (name.enabled && hasName) || sound.enabled;
  return (
    <Popover opened={open} onChange={setOpen} position="top" withArrow trapFocus returnFocus>
      <Popover.Target>
        <Button
          variant={active ? 'light' : 'subtle'}
          mih={48}
          leftSection={<IconBellRinging size={22} aria-hidden="true" />}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {t('quick.button')}
        </Button>
      </Popover.Target>
      <Popover.Dropdown role="dialog" aria-label={t('quick.title')}>
        <Stack gap="sm" className="dc-alerts-quick">
          <Switch
            label={t('quick.name')}
            description={hasName ? undefined : t('quick.nameOff')}
            checked={name.enabled && hasName}
            disabled={!hasName}
            onChange={(e) => setNameConfig({ enabled: e.currentTarget.checked })}
          />
          <Switch label={t('quick.sounds')} checked={sound.enabled} onChange={(e) => setSoundConfig({ enabled: e.currentTarget.checked })} />
          <SoundStatusLine />
          <Text size="sm">
            <Anchor
              component="button"
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/settings/alerts');
              }}
            >
              {t('quick.settings')}
            </Anchor>
          </Text>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

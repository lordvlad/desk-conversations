import { IconQrcode } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Button, Stack, Text } from '@mantine/core';
import { settingsStore } from '@dc/store';
import { registerAdvancedBlock, registerBanner, registerBottomBarItem, registerHomeAction, registerRoute, registerSessionHook, navigate } from '../../ext';
import { defaultSpeechLanguage } from '../../i18n';
import { CaptionSession, getActiveSession } from '../../session';
import { whenRosterLoaded } from '../../lib/rosterReady';
import { defaultSessionTitle } from '../../lib/format';
import { GuestRequestBanner, GuestsButton } from './Controls';
import { GuestRoute } from './GuestRoute';
import { GuestSettingsBlock } from './TurnSettings';
import { bindSession, setPanelOpen } from './hostManager';

// Guest page: `#join=<room>&k=<secret>` → /join (chromeless)
registerRoute({ id: 'join', path: '/join', component: GuestRoute, chromeless: true, titleKey: 'guests:join.title' });

// Host: the room lives exactly as long as the capture session
registerSessionHook({ id: 'guests', onStart: (session) => bindSession(session) });
registerBottomBarItem({ id: 'guests', order: 30, component: GuestsButton });
registerBanner({ id: 'guest-requests', order: 5, component: GuestRequestBanner });
registerAdvancedBlock({ id: 'guests', order: 40, component: GuestSettingsBlock });

function InviteHomeAction() {
  const { t, i18n } = useTranslation('guests');
  const { t: th } = useTranslation('home');
  const invite = async () => {
    if (!getActiveSession()) {
      const participants = await whenRosterLoaded();
      const s = settingsStore.getState();
      try {
        await CaptionSession.start({
          engineId: s.engineId,
          language: s.speechLanguage ?? defaultSpeechLanguage(),
          title: defaultSessionTitle((date) => th('defaultTitle', { date }), Date.now(), i18n.language),
          participants,
          presetId: s.activePresetId ?? 'default',
          micLabel: th('micLabel'),
        });
      } catch {
        // the failure is published to the session status; the live screen shows it
      }
    }
    navigate('/live');
    setPanelOpen(true);
  };
  return (
    <Stack gap={4}>
      <Button variant="default" size="md" mih={56} leftSection={<IconQrcode size={22} aria-hidden />} onClick={() => void invite()}>
        {t('home.invite')}
      </Button>
      <Text size="xs" c="dimmed" ta="center">
        {t('home.inviteHint')}
      </Text>
    </Stack>
  );
}
registerHomeAction({ id: 'invite-guests', order: 30, component: InviteHomeAction });

import { IconBellRinging } from '@tabler/icons-react';
import {
  registerBanner,
  registerBottomBarItem,
  registerBubbleDecoration,
  registerOverlay,
  registerSessionHook,
  registerSettingsSection,
} from '../../ext';
import { AlertFlash } from './AlertFlash';
import { AlertsButton } from './AlertsButton';
import { AlertsSettings } from './AlertsSettings';
import { NameHit } from './NameHit';
import { SoundBanner } from './SoundBanner';
import { startNameAlerts } from './nameAlerts';
import { SoundEventsController, startUrgentSoundAlerts } from './soundEvents';
import './alerts.css';

// Settings → Alerts (between General 10/Engines 20 and Appearance 30)
registerSettingsSection({
  id: 'alerts',
  order: 25,
  titleKey: 'alerts:title',
  descriptionKey: 'alerts:description',
  icon: <IconBellRinging size={22} />,
  component: AlertsSettings,
});

// Live view: full-screen flash, "Alerts" quick button, sound-model error banner, bubble badge
registerOverlay({ id: 'alerts.flash', component: AlertFlash });
registerBottomBarItem({ id: 'alerts', order: 20, component: AlertsButton });
registerBanner({ id: 'alerts.sound', order: 40, component: SoundBanner });
registerBubbleDecoration({ id: 'alerts.name-hit', placement: 'after-text', component: NameHit });

// Name alerts and urgent-sound alerts watch the transcript ops for the lifetime of the page, so they also run on a
// guest device (ops arrive with origin 'remote') — §5.7: guest-side alerts are computed locally.
startNameAlerts();
startUrgentSoundAlerts();

// Sound events: YAMNet on every source of the running capture session.
registerSessionHook({
  id: 'alerts.sound-events',
  onStart(session) {
    const controller = new SoundEventsController(session);
    return () => controller.stop();
  },
});

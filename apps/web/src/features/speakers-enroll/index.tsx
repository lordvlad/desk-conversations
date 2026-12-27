import { IconFingerprint } from '@tabler/icons-react';
import { registerHomeAction, registerParticipantAction, registerRoute, registerSettingsSection } from '../../ext';
import { EnrollScreen } from './EnrollScreen';
import { ParticipantVoiceActions } from './ParticipantVoiceActions';
import { VoicesSettings } from './VoicesSettings';
import { WhosHereButton } from './WhosHereButton';
import './enroll.css';

registerRoute({ id: 'enroll', path: '/enroll', component: EnrollScreen, chromeless: true, titleKey: 'enrollment:title' });
registerHomeAction({ id: 'enroll', order: 10, component: WhosHereButton });
registerParticipantAction({ id: 'enroll-voice', order: 10, component: ParticipantVoiceActions });
registerSettingsSection({
  id: 'voices',
  order: 42,
  titleKey: 'enrollment:settings.title',
  descriptionKey: 'enrollment:settings.description',
  icon: <IconFingerprint size={22} />,
  component: VoicesSettings,
});

export { enrollStore, useEnroll, type EnrollState } from './enrollStore';

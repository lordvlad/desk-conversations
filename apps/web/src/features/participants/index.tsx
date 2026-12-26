import { registerRoute } from '../../ext';
import { ParticipantsScreen } from './ParticipantsScreen';

registerRoute({
  id: 'participants',
  path: '/participants',
  component: ParticipantsScreen,
  chromeless: true,
  titleKey: 'participants:title',
});

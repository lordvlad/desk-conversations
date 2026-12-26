import { registerRoute } from '../../ext';
import { HistoryScreen } from './HistoryScreen';

registerRoute({
  id: 'history',
  path: '/history/:id?',
  component: HistoryScreen,
  chromeless: true,
  titleKey: 'common:nav.history',
});

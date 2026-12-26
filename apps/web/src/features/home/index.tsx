import { registerRoute } from '../../ext';
import { HomeScreen } from './HomeScreen';

registerRoute({
  id: 'home',
  path: '/',
  component: HomeScreen,
  chromeless: true,
  titleKey: 'common:appName',
});

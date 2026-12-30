import { registerEngineCardExtra, registerRoute } from '../../ext';
import { GuideLink } from './GuideLink';
import { GuideScreen } from './GuideScreen';

registerRoute({
  id: 'guide',
  path: '/guide/:id',
  component: GuideScreen,
  chromeless: true,
  titleKey: 'guides:title',
});

// above the credential editor (order 10) of engines that have a setup guide
registerEngineCardExtra({ id: 'setup-guide', order: 5, engineIds: ['deepgram'], component: GuideLink });

import { registerAttributorFactory, registerBanner, registerSessionHook } from '../../ext';
import { fusionAttributorFactory, runtimeForSession } from './attributor';
import { ModelsBanner } from './ModelsBanner';

// Speaker separation runtime (DESIGN §5): the fusion attributor wins over the default source attributor; the session
// hook attaches the capture session (audio sources) to the per-session runtime the factory created.
registerAttributorFactory(fusionAttributorFactory);

registerSessionHook({
  id: 'speakers',
  onStart(session) {
    runtimeForSession(session.session.id)?.attach(session);
  },
});

registerBanner({ id: 'speaker-models', order: 5, component: ModelsBanner });

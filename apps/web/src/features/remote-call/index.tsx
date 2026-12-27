import { registerBanner, registerBottomBarItem, registerHomeAction } from '../../ext';
import { RemoteBanner, RemoteCallButton } from './RemoteCallUi';
import { RemoteCallHome } from './RemoteCallHome';
import './remote.css';

// Remote call (desktop): tab/system audio as source "Remote" + the microphone as "Room" (two engine sessions, §6).
registerHomeAction({ id: 'remote-call', order: 30, component: RemoteCallHome });
registerBottomBarItem({ id: 'remote-call', order: 30, component: RemoteCallButton });
registerBanner({ id: 'remote-call', order: 30, component: RemoteBanner });

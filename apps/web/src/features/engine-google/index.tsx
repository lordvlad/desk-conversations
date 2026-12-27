import { googleEngine } from '@dc/engines';
import { registerEngine, registerEngineCardExtra } from '../../ext';
import { GoogleAuthExtra } from './GoogleAuthExtra';
import { installGoogleAuth } from './auth';

installGoogleAuth();
registerEngine(googleEngine);
registerEngineCardExtra({ id: 'google-auth', order: 10, engineIds: ['google'], component: GoogleAuthExtra });

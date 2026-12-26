import '@mantine/core/styles.css';
import './appearance/fonts.css';
import './styles/app.css';
import { createRoot } from 'react-dom/client';
import { initI18n } from './i18n';
import { startAppearanceRuntime } from './appearance/runtime';
import { registerServiceWorker } from './pwa/register';
import { rosterStore } from './state/roster';
// side-effect imports: every feature registers its routes / settings sections / engines / slots
import './generated/features';
import { App } from './App';
import { installDebugHandle } from './debugHandle';

initI18n();
startAppearanceRuntime();
void rosterStore.getState().load();
void registerServiceWorker();

installDebugHandle();

createRoot(document.getElementById('root')!).render(<App />);

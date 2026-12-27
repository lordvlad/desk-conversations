import { settingsStore } from '@dc/store';
import { resetMintMemory, setRelayUrlProvider } from '@dc/engines';
import { registerAdvancedBlock } from '../../ext';
import { RELAY_URL_KEY } from './relayUrl';
import { RelaySettings } from './RelaySettings';

// Engines (token mint, Google proxy) and guests (room signaling) read the URL through this provider.
setRelayUrlProvider(() => settingsStore.getState().getExtra<string>(RELAY_URL_KEY, ''));
// a different relay may allow what the previous one did not: forget which providers were found blocked
settingsStore.subscribe((s, prev) => {
  if (s.extras[RELAY_URL_KEY] !== prev.extras[RELAY_URL_KEY]) resetMintMemory();
});

registerAdvancedBlock({ id: 'relay', order: 30, component: RelaySettings });

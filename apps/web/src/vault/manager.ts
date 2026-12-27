import { VaultManager, type VaultBroadcast } from '@dc/store';

/** Other tabs announce vault changes here so this tab drops a key that no longer matches the stored data. */
const CHANNEL = 'dc.vault';

function createBroadcast(): VaultBroadcast | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel(CHANNEL);
  return {
    post: () => channel.postMessage('changed'),
    subscribe(listener) {
      const onMessage = () => listener();
      channel.addEventListener('message', onMessage);
      return () => channel.removeEventListener('message', onMessage);
    },
  };
}

/** The app's single vault. `features/vault` installs it with `setKeyProvider` and loads it at startup. */
export const vaultManager = new VaultManager({ broadcast: createBroadcast() });

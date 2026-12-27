import { IconKey } from '@tabler/icons-react';
import { setKeyProvider } from '@dc/store';
import { registerAppHost, registerSettingsSection } from '../../ext';
import { requestUnlockPrompt, startIdleLock, vaultManager } from '../../vault';
import { VaultHost } from './VaultHost';
import { VaultSection } from './VaultSection';

// Every credential/voice-profile seal/open goes through the vault from now on: passphrase/passkey vaults start locked
// and `getKey()` opens the unlock modal (rendered by the app host below) when something needs a key.
setKeyProvider(vaultManager);
vaultManager.setUnlockHandler(requestUnlockPrompt);
void vaultManager.load().catch(() => {
  // unreadable vault settings: the app keeps running in local mode, Settings → Key vault offers "Erase vault"
});
startIdleLock();

registerAppHost({ id: 'vault', order: 10, component: VaultHost });
registerSettingsSection({
  id: 'vault',
  order: 45,
  titleKey: 'vault:title',
  descriptionKey: 'vault:description',
  icon: <IconKey size={22} />,
  component: VaultSection,
});

import { AcknowledgeDialog } from './AcknowledgeDialog';
import { UnlockModal } from './UnlockModal';

/** Registered through `registerAppHost`: the vault dialogs that can appear on any screen. */
export function VaultHost() {
  return (
    <>
      <UnlockModal />
      <AcknowledgeDialog />
    </>
  );
}

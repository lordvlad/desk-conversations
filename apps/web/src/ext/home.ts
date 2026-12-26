import type { ComponentType } from 'react';
import type { Participant } from '@dc/core';
import { createRegistry, type RegistryItem } from './registry';

/** Secondary actions on the Home screen ("Who's here?", "Invite by QR", …). */
export const homeActions = createRegistry<RegistryItem & { component: ComponentType }>();
export const registerHomeAction = homeActions.register;

/** Extra per-participant controls in the Participants screen (merge/split, enroll, …). */
export const participantActions = createRegistry<RegistryItem & { component: ComponentType<{ participant: Participant }> }>();
export const registerParticipantAction = participantActions.register;

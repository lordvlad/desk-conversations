import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { HostRoomState } from '@dc/rtc';
import { guestsManager } from './hostManager';

const emptyState: HostRoomState = { phase: 'closed', roomId: '', joinUrl: '', transports: {}, guests: [], sharing: 'whole' };
const emptyStore = createStore<HostRoomState>(() => emptyState);

export const useManager = <T,>(selector: (s: ReturnType<typeof guestsManager.getState>) => T): T => useStore(guestsManager, selector);

/** Host room state (guests, transports, sharing); the empty state while no room exists. */
export function useHostRoom<T>(selector: (s: HostRoomState) => T): T {
  const room = useStore(guestsManager, (s) => s.room);
  return useStore(room?.store ?? emptyStore, selector);
}

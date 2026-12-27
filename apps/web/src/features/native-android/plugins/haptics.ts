import { registerPlugin } from '@capacitor/core';

export type HapticEffect = 'click' | 'doubleClick' | 'heavyClick' | 'tick';

/** Vibrator patterns and predefined effects (Kotlin: plugins/HapticsPlugin). */
export interface HapticsPlugin {
  hasVibrator(): Promise<{ supported: boolean }>;
  /** `navigator.vibrate` convention: `[vibrate, pause, vibrate, …]` in ms (the first entry vibrates); optional amplitudes 1..255, one per vibrate entry */
  vibrate(o: { pattern: number[]; amplitudes?: number[] }): Promise<void>;
  effect(o: { name: HapticEffect }): Promise<void>;
  cancel(): Promise<void>;
}

export const Haptics = registerPlugin<HapticsPlugin>('Haptics');

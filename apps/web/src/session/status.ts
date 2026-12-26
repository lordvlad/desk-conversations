import { createStore } from 'zustand/vanilla';
import type { SourceKind } from '@dc/core';

export type SourceState = 'connecting' | 'live' | 'reconnecting' | 'closed' | 'error';

export type SessionSourceStatus = { id: string; label: string; kind: SourceKind; state: SourceState };

export type SessionStatus = {
  phase: 'idle' | 'starting' | 'live' | 'paused' | 'stopping' | 'error';
  sessionId?: string;
  engineId?: string;
  language?: string;
  startedAt?: number;
  sources: Record<string, SessionSourceStatus>;
  /** smoothed speech-onset → first-interim delay, ms (an estimate; undefined until measured) */
  latencyMs?: number;
  /** last engine/audio problem; `code` indexes `errors:engine.*` / `errors:audio.*` */
  error?: { code: string; message: string; fatal: boolean; scope: 'audio' | 'engine' };
};

const idle: SessionStatus = { phase: 'idle', sources: {} };

export const sessionStatusStore = createStore<SessionStatus>(() => idle);

export const resetSessionStatus = () => sessionStatusStore.setState(idle, true);

/** Shared builders for tests (not exported from the package). */
import type { Participant, Segment, Session, Source, SoundEvent } from '@dc/core';

export const session = (id = 's1', extra: Partial<Session> = {}): Session => ({
  id,
  title: 'Test session',
  startedAt: Date.UTC(2024, 4, 3, 14, 30),
  language: 'de-DE',
  engineId: 'webspeech',
  engineConfigRef: 'webspeech',
  presetId: 'default',
  participantIds: [],
  ...extra,
});

export const person = (id: string, name = id, extra: Partial<Participant> = {}): Participant => ({
  id,
  name,
  color: 'palette:0',
  side: 'left',
  isMe: false,
  aliases: [],
  ...extra,
});

export const source = (id = 'src1', sessionId = 's1'): Source => ({ id, sessionId, kind: 'mic', label: 'Mic' });

export const segment = (id: string, t0: number, extra: Partial<Segment> = {}): Segment => ({
  id,
  sessionId: 's1',
  sourceId: 'src1',
  attribution: 'source',
  candidates: [],
  p1: 1,
  margin: 1,
  text: id,
  t0,
  t1: t0 + 500,
  final: true,
  edited: false,
  ...extra,
});

export const sound = (id: string, t0: number, extra: Partial<SoundEvent> = {}): SoundEvent => ({
  id,
  sessionId: 's1',
  sourceId: 'src1',
  category: 'doorbell',
  label: 'Doorbell',
  confidence: 0.9,
  t0,
  t1: t0 + 1000,
  ...extra,
});

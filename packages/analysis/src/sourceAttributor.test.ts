import { describe, expect, test } from 'bun:test';
import type { Participant, Source } from '@dc/core';
import { createSourceAttributor } from './sourceAttributor';
import type { AttributionInput } from './types';

const person = (id: string): Participant => ({ id, name: id, color: '#000000', side: 'left', isMe: false, aliases: [] });
const source = (patch: Partial<Source> = {}): Source => ({ id: 's1', sessionId: 'sess', kind: 'mic', label: 'Mic', ...patch });
const input = (over: Partial<AttributionInput> = {}): AttributionInput => ({
  segment: { id: 'g1', sourceId: 's1', text: 'hi', t0: 0, t1: 100, final: true },
  source: source(),
  participants: [person('anna'), person('ben')],
  ...over,
});
const ctx = { sessionId: 'sess', participants: [] as Participant[] };

describe('source attributor', () => {
  test('a source bound to a participant is exact', async () => {
    const r = await createSourceAttributor(ctx).attribute(input({ source: source({ kind: 'guest', participantId: 'ben' }) }));
    expect(r.kind).toBe('source');
    expect(r.speakerId).toBe('ben');
    expect(r.attribution).toMatchObject({ top: 'ben', p1: 1, margin: 1 });
    expect(r.attribution.candidates[0]!.evidence).toEqual({ source: 'exact', windows: 0 });
  });

  test('a plain mic goes to the primary participant', async () => {
    const r = await createSourceAttributor({ ...ctx, primaryParticipantId: 'anna' }).attribute(input());
    expect(r).toMatchObject({ kind: 'source', speakerId: 'anna' });
    expect(r.attribution.p1).toBe(1);
  });

  test('the participant binding beats the primary participant', async () => {
    const r = await createSourceAttributor({ ...ctx, primaryParticipantId: 'anna' }).attribute(
      input({ source: source({ participantId: 'ben' }) }),
    );
    expect(r.speakerId).toBe('ben');
  });

  test('primary participant only applies to mic sources', async () => {
    const r = await createSourceAttributor({ ...ctx, primaryParticipantId: 'anna' }).attribute(
      input({ source: source({ kind: 'tab' }) }),
    );
    expect(r.speakerId).toBeUndefined();
  });

  test('unknown speaker: undefined speakerId, single "new" candidate, kind cluster', async () => {
    const r = await createSourceAttributor(ctx).attribute(input());
    expect(r.speakerId).toBeUndefined();
    expect(r.kind).toBe('cluster');
    expect(r.attribution.candidates).toEqual([{ speakerId: 'new', p: 1, evidence: { windows: 0 } }]);
    expect(r.attribution.top).toBe('new');
  });

  test('unknown speaker with a provider diarization label is kind provider and keeps the label as evidence', async () => {
    const r = await createSourceAttributor(ctx).attribute(input({ providerLabel: 'spk_2' }));
    expect(r.kind).toBe('provider');
    expect(r.attribution.candidates[0]!.evidence).toEqual({ windows: 0, providerLabel: 'spk_2' });
  });

  test('participant ids missing from the session are treated as unknown', async () => {
    const a = createSourceAttributor({ ...ctx, primaryParticipantId: 'ghost' });
    expect((await a.attribute(input())).speakerId).toBeUndefined();
    expect((await a.attribute(input({ source: source({ participantId: 'ghost2' }) }))).speakerId).toBeUndefined();
  });
});

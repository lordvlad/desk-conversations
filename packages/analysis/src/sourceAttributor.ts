import type { Attribution } from '@dc/core';
import { buildAttribution } from './candidates';
import type { AttributionInput, AttributionResult, Attributor, AttributorContext } from './types';

export const SOURCE_ATTRIBUTOR_ID = 'source';

function exact(speakerId: string): Attribution {
  return buildAttribution([{ speakerId, p: 1, evidence: { source: 'exact', windows: 0 } }]);
}

/**
 * Default attributor: speaker identity from the audio source alone.
 *
 * 1. the source belongs to a participant (guest track, tab audio assigned to someone) → that participant;
 * 2. a mic source with a `primaryParticipantId` (un-diarized single mic) → that participant;
 * 3. otherwise the speaker is unknown: `speakerId` undefined and a single `'new'` candidate with p = 1.
 *
 * Cases 1–2 are kind `'source'` (§5.5 "source: exact"). For case 3 the kind is `'provider'` when the engine
 * delivered a diarization label — the label is the only signal that told these voices apart, even though we
 * cannot map it to a participant — and `'cluster'` otherwise (an anonymous, not yet identified voice).
 * Participant ids that are not in `input.participants` are treated as unknown.
 */
export function createSourceAttributor(ctx: AttributorContext): Attributor {
  return {
    id: SOURCE_ATTRIBUTOR_ID,
    attribute(input: AttributionInput): AttributionResult {
      const known = (id: string | undefined): id is string => !!id && input.participants.some((p) => p.id === id);
      const direct = input.source.participantId;
      if (known(direct)) return { kind: 'source', speakerId: direct, attribution: exact(direct) };
      if (input.source.kind === 'mic' && known(ctx.primaryParticipantId)) {
        return { kind: 'source', speakerId: ctx.primaryParticipantId, attribution: exact(ctx.primaryParticipantId) };
      }
      return {
        kind: input.providerLabel !== undefined ? 'provider' : 'cluster',
        speakerId: undefined,
        attribution: buildAttribution([
          {
            speakerId: 'new',
            p: 1,
            evidence: { windows: 0, ...(input.providerLabel !== undefined ? { providerLabel: input.providerLabel } : {}) },
          },
        ]),
      };
    },
  };
}

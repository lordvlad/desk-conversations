/**
 * Pure state machine of the "Who's here?" flow (no stores, no I/O): consent → people → round (one take per person) →
 * processing (profiles are computed and saved) → summary. `enrollStore` wraps these transitions; they are tested alone.
 */
export type EnrollStep = 'consent' | 'people' | 'round' | 'processing' | 'summary';

/** `enrolled` = profile saved; `skipped` = the person was skipped in the round; `tooLittle` = not enough clean speech. */
export type PersonStatus = 'enrolled' | 'skipped' | 'tooLittle';

export type Take = {
  /** clean-window embeddings collected for the current take */
  embeddings: Float32Array[];
  /** 0 for the first take, +1 per retake (selects another sentence) */
  attempt: number;
  /** the tracker reported ≥ 6 s of clean speech */
  done: boolean;
};

export type FlowState = {
  step: EnrollStep;
  /** participant ids ticked in the "choose people" step (roster order is applied by the screen) */
  selected: string[];
  /** ids recorded in the current round, in order */
  queue: string[];
  /** index into `queue`; `queue.length` once everybody was handled */
  current: number;
  takes: Record<string, Take>;
  /** outcome per person of this visit (also of earlier rounds when single people were re-recorded) */
  status: Record<string, PersonStatus>;
  /** everybody who took part in this visit, in order (the summary lists them) */
  sessionIds: string[];
};

/** Upper bound of embeddings kept per take (≈ 18 s of overlapping windows); the profile keeps a diverse subset. */
export const MAX_TAKE_EMBEDDINGS = 24;

export function initialFlow(opts: { consent: boolean; selected?: readonly string[] }): FlowState {
  return {
    step: opts.consent ? 'people' : 'consent',
    selected: [...(opts.selected ?? [])],
    queue: [],
    current: 0,
    takes: {},
    status: {},
    sessionIds: [],
  };
}

export function grantConsent(s: FlowState): FlowState {
  return s.step === 'consent' ? { ...s, step: 'people' } : s;
}

export function toggleSelected(s: FlowState, id: string): FlowState {
  return { ...s, selected: s.selected.includes(id) ? s.selected.filter((x) => x !== id) : [...s.selected, id] };
}

export function setSelected(s: FlowState, ids: readonly string[]): FlowState {
  return { ...s, selected: [...new Set(ids)] };
}

const freshTake = (attempt = 0): Take => ({ embeddings: [], attempt, done: false });

const startQueue = (s: FlowState, ids: readonly string[]): FlowState => {
  const queue = [...new Set(ids)];
  const status = Object.fromEntries(Object.entries(s.status).filter(([id]) => !queue.includes(id)));
  return {
    ...s,
    status,
    step: queue.length > 0 ? 'round' : 'summary',
    queue,
    current: 0,
    takes: Object.fromEntries(queue.map((id) => [id, freshTake(s.takes[id] ? s.takes[id]!.attempt + 1 : 0)])),
    sessionIds: [...s.sessionIds, ...queue.filter((id) => !s.sessionIds.includes(id))],
  };
};

/** "Start" in the people step: records everybody ticked (in the given order). No selection = skip to the summary. */
export function startRound(s: FlowState, orderedIds: readonly string[]): FlowState {
  return startQueue({ ...s, takes: {} }, orderedIds.filter((id) => s.selected.includes(id)));
}

/** "Re-record" in the summary: a one-person round that keeps everybody else's result. */
export function rerecord(s: FlowState, id: string): FlowState {
  return startQueue(s, [id]);
}

export const currentId = (s: FlowState): string | undefined => (s.step === 'round' ? s.queue[s.current] : undefined);

export function addEmbedding(s: FlowState, id: string, emb: Float32Array): FlowState {
  const take = s.takes[id];
  if (!take || take.embeddings.length >= MAX_TAKE_EMBEDDINGS) return s;
  return { ...s, takes: { ...s.takes, [id]: { ...take, embeddings: [...take.embeddings, emb] } } };
}

export function setTakeDone(s: FlowState, id: string, done: boolean): FlowState {
  const take = s.takes[id];
  return take && take.done !== done ? { ...s, takes: { ...s.takes, [id]: { ...take, done } } } : s;
}

/** "Retry": throws the current take away and records it again with the next sentence. */
export function retake(s: FlowState): FlowState {
  const id = currentId(s);
  const take = id ? s.takes[id] : undefined;
  if (!id || !take) return s;
  return { ...s, takes: { ...s.takes, [id]: freshTake(take.attempt + 1) } };
}

function advance(s: FlowState): FlowState {
  const current = s.current + 1;
  return current >= s.queue.length ? { ...s, current, step: 'processing' } : { ...s, current };
}

/** "Next person" (only after the take is done). */
export function nextPerson(s: FlowState): FlowState {
  const id = currentId(s);
  return id && s.takes[id]?.done ? advance(s) : s;
}

/** "Skip this person" in the round. */
export function skipCurrent(s: FlowState): FlowState {
  const id = currentId(s);
  return id ? advance({ ...s, status: { ...s.status, [id]: 'skipped' } }) : s;
}

/** Recordings that go into the profile computation (everybody of the queue who has any embeddings and was not skipped). */
export function recordedIds(s: FlowState): string[] {
  return s.queue.filter((id) => s.status[id] !== 'skipped' && (s.takes[id]?.embeddings.length ?? 0) > 0);
}

/** The profile computation finished: `enrolled` got a profile, `tooLittle` had too few windows. */
export function applyResult(s: FlowState, result: { enrolled: readonly string[]; tooLittle: readonly string[] }): FlowState {
  const status = { ...s.status };
  for (const id of s.queue) if (status[id] !== 'skipped') delete status[id];
  for (const id of result.enrolled) status[id] = 'enrolled';
  for (const id of result.tooLittle) status[id] = 'tooLittle';
  return { ...s, step: 'summary', status };
}

/** Index/total of the current person for "Person 2 of 3". */
export function position(s: FlowState): { index: number; total: number } {
  return { index: Math.min(s.current, Math.max(0, s.queue.length - 1)) + 1, total: s.queue.length };
}

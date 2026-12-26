import type { Segment, SoundEvent } from '@dc/core';
import type { TranscriptOp, TranscriptStore } from '@dc/store';
import type { HostToGuest, SharingMode } from './wire';

type GuestView = { joinedAtMs: number; visible: boolean };

/**
 * Mirrors the host transcript to guests (DESIGN §5.7 "Guest transcript view"): every local op is forwarded
 * verbatim to guests whose view is on; a joining guest (and every guest when sharing is re-enabled) first gets
 * a snapshot, restricted to "from their join time" when so configured. Turning sharing off sends
 * `sharingDisabled` at once.
 */
export class GuestTranscriptSync {
  private views = new Map<string, GuestView>();
  private off: () => void;

  constructor(
    private store: TranscriptStore,
    private send: (guestId: string, msg: HostToGuest) => void,
    private mode: SharingMode,
    /** ms since session start (the time base of `Segment.t0`) */
    private sinceStart: () => number = () => Date.now() - (store.getState().session?.startedAt ?? Date.now()),
  ) {
    this.off = store.getState().subscribeOps((op, origin) => {
      if (origin !== 'local') return;
      for (const [id, v] of this.views) if (v.visible) this.send(id, { t: 'ops', ops: [op] });
    });
  }

  get sharing(): SharingMode {
    return this.mode;
  }

  addGuest(guestId: string): void {
    // a rejoining guest keeps its original join time ("from their join time" must not move forward)
    const joinedAtMs = this.views.get(guestId)?.joinedAtMs ?? this.sinceStart();
    this.views.set(guestId, { joinedAtMs, visible: false });
    this.refresh(guestId);
  }

  /** Re-sends the view after a reconnect (the guest's store was kept, but ops may have been missed). */
  resync(guestId: string): void {
    this.refresh(guestId);
  }

  removeGuest(guestId: string): void {
    this.views.delete(guestId);
  }

  setMode(mode: SharingMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    for (const id of this.views.keys()) this.refresh(id);
  }

  private refresh(guestId: string): void {
    const view = this.views.get(guestId);
    if (!view) return;
    if (this.mode === 'nothing') {
      view.visible = false;
      this.send(guestId, { t: 'sharingDisabled' });
      return;
    }
    view.visible = true;
    this.send(guestId, { t: 'sharing', sharing: this.mode });
    this.send(guestId, { t: 'ops', ops: [this.snapshotFor(view)] });
  }

  snapshotFor(view: { joinedAtMs: number }): Extract<TranscriptOp, { op: 'snapshot' }> {
    const snap = this.store.getState().snapshot();
    if (this.mode !== 'fromJoin') return snap;
    const segments: Segment[] = snap.segments.filter((s) => s.t0 >= view.joinedAtMs);
    const soundEvents: SoundEvent[] = snap.soundEvents.filter((e) => e.t0 >= view.joinedAtMs);
    return { ...snap, segments, soundEvents };
  }

  dispose(): void {
    this.off();
    this.views.clear();
  }
}

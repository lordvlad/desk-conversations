import { SOUND_CATEGORIES, SoundEventTracker, createSoundDetector, type SoundDetector, type SoundEventUpdate } from '@dc/alerts';
import { newId, type SoundEvent } from '@dc/core';
import { settingsStore, transcriptStore } from '@dc/store';
import { i18next } from '../../i18n';
import type { CaptionSession } from '../../session';
import { sessionStatusStore } from '../../session/status';
import { triggerAlert } from './alertStore';
import { SOUND_KEY, getSoundConfig } from './config';
import { VIBRATE_URGENT } from './flash';
import { soundStatusStore } from './soundStatus';

/** Chip text for a category (and optional sub-label, e.g. doorbell → knock), in the UI language of this device. */
export function soundLabel(category: string, sub?: string): string {
  const specific = sub ? `alerts:sound.${category}_${sub}` : undefined;
  if (specific && i18next.exists(specific)) return i18next.t(specific as 'alerts:sound.doorbell');
  return i18next.t(`alerts:sound.${category}` as 'alerts:sound.doorbell');
}

/** `<base>workers/…` URLs, relative to the page like every other asset (GitHub Pages sub-path safe). */
const workerUrl = () => new URL('workers/yamnet.worker.js', document.baseURI);
const ortBase = () => new URL('workers/ort/', document.baseURI).href;

/**
 * Runs sound-event detection for one capture session: a YAMNet worker for ALL sources (those present now and every
 * source added later — tab audio, guests — found through the session status), the category tracker, and the
 * transcript `soundEvent` ops. Follows the master switch and the per-category settings live.
 */
export class SoundEventsController {
  private detector: SoundDetector | undefined;
  private tracker: SoundEventTracker;
  private analysed = new Map<string, () => void>();
  private offs: (() => void)[] = [];
  private events = new Map<string, SoundEvent>();
  private flushTimer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;

  constructor(private session: CaptionSession) {
    this.tracker = new SoundEventTracker(
      () => getSoundConfig().categories,
      () => newId('snd_'),
    );
    this.offs.push(
      settingsStore.subscribe((s, prev) => {
        if (s.extras[SOUND_KEY] !== prev.extras[SOUND_KEY]) this.refresh();
      }),
      sessionStatusStore.subscribe(() => this.syncSources()),
    );
    this.refresh();
  }

  /** (Re)creates or tears down the detector according to the master switch. */
  private refresh(): void {
    if (this.stopped) return;
    const enabled = getSoundConfig().enabled;
    if (enabled && !this.detector) {
      this.detector = createSoundDetector({
        workerUrl: workerUrl(),
        ortBase: ortBase(),
        epochMs: this.session.session.startedAt,
        onStatus: (s) => soundStatusStore.setState(s, true),
        onWindow: (w) => this.apply(this.tracker.push(w)),
      });
      this.flushTimer = setInterval(() => this.apply(this.tracker.flush(Date.now() - this.session.session.startedAt)), 1000);
      this.syncSources();
    } else if (!enabled && this.detector) {
      this.teardownDetector();
    }
  }

  private teardownDetector(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = undefined;
    this.apply(this.tracker.endAll(Date.now() - this.session.session.startedAt));
    for (const stop of this.analysed.values()) stop();
    this.analysed.clear();
    this.detector?.close();
    this.detector = undefined;
    soundStatusStore.setState({ state: 'idle' }, true);
  }

  /** Attach to sources that appeared, detach from those that closed. */
  private syncSources(): void {
    const detector = this.detector;
    if (!detector || this.stopped) return;
    const { sources } = sessionStatusStore.getState();
    for (const [id, stop] of [...this.analysed]) {
      if (sources[id]?.state === 'closed' || !this.session.getHandle(id)) {
        stop();
        this.analysed.delete(id);
      }
    }
    for (const s of Object.values(sources)) {
      if (s.state === 'closed' || this.analysed.has(s.id)) continue;
      const handle = this.session.getHandle(s.id);
      if (handle) this.analysed.set(s.id, detector.addSource(handle));
    }
  }

  private apply(updates: readonly SoundEventUpdate[]): void {
    for (const u of updates) {
      const prev = this.events.get(u.eventId);
      const event: SoundEvent = {
        id: u.eventId,
        sessionId: this.session.session.id,
        sourceId: u.sourceId,
        category: u.category,
        label: prev?.label ?? soundLabel(u.category, u.sub),
        confidence: Math.round(u.confidence * 100) / 100,
        t0: u.t0,
        t1: u.t1,
      };
      this.events.set(u.eventId, event);
      // the transcript store announces the op to every listener (persistence, guests, the urgent-flash watcher)
      transcriptStore.getState().addSoundEvent(event);
      if (u.type === 'end') this.events.delete(u.eventId);
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.teardownDetector();
    this.stopped = true;
    for (const off of this.offs.splice(0)) off();
  }
}

/**
 * Flash/vibrate for urgent sound events. Watches the `soundEvent` ops (so a guest's phone alerts for events its host
 * detected, as §5.7 requires) and reacts once per event id.
 */
export function startUrgentSoundAlerts(): () => void {
  const seen = new Set<string>();
  return transcriptStore.getState().subscribeOps((op) => {
    if (op.op === 'clear' || op.op === 'snapshot') {
      seen.clear();
      return;
    }
    if (op.op !== 'soundEvent' || seen.has(op.event.id)) return;
    seen.add(op.event.id);
    if (seen.size > 500) seen.delete(seen.values().next().value as string);
    if (!URGENT.has(op.event.category)) return;
    const config = getSoundConfig();
    triggerAlert({
      kind: 'sound',
      label: op.event.label,
      flash: config.flashUrgent,
      vibrate: config.vibrateUrgent ? VIBRATE_URGENT : false,
    });
  });
}

const URGENT = new Set<string>(SOUND_CATEGORIES.filter((c) => c.urgent).map((c) => c.id));

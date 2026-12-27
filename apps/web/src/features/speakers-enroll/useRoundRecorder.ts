import { useEffect, useState } from 'react';
import { enrollStore, useEnroll } from './enrollStore';
import { loadEnrollModels, openEnrollRecorder, type EnrollRecorder } from './recorder';

/**
 * Owns the microphone and the analysis pipeline of the round: loads the models (progress → `enrollStore.models`), opens
 * the microphone, and starts a fresh quality take whenever the current person (or their attempt) changes.
 * Everything is released when the round screen unmounts — also while loading — so the microphone never stays on.
 * Returns `restart` for the "Try again" button after a model/microphone failure.
 */
export function useRoundRecorder(): { restart(): void } {
  const [key, setKey] = useState(0);
  const [recorder, setRecorder] = useState<EnrollRecorder>();
  const personId = useEnroll((s) => (s.flow.step === 'round' ? s.flow.queue[s.flow.current] : undefined));
  const attempt = useEnroll((s) => (personId ? s.flow.takes[personId]?.attempt : undefined));

  useEffect(() => {
    let cancelled = false;
    let opened: EnrollRecorder | undefined;
    const store = () => enrollStore.getState();
    store().setError(undefined);

    void (async () => {
      if (store().models.status !== 'ready') {
        store().setModels({ status: 'loading', progress: 0 });
        try {
          const ready = await loadEnrollModels((progress) => {
            if (!cancelled) store().setModels({ progress });
          });
          if (cancelled) return;
          store().setModels({ status: 'ready', progress: 1, embedder: ready.embedder, provider: ready.provider });
        } catch (e) {
          if (cancelled) return;
          store().setModels({ status: 'error' });
          store().fail(e);
          return;
        }
      }
      store().setMic('starting');
      try {
        opened = await openEnrollRecorder({
          onQuality: (id, fb) => store().setQuality(fb, id),
          onClean: (id, embedding) => store().recordClean(id, embedding),
          onEnded: () => {
            store().setMic('error');
            store().setError({ kind: 'micMissing' });
          },
        });
        if (cancelled) {
          await opened.close();
          return;
        }
        setRecorder(opened);
        store().setMic('on');
      } catch (e) {
        if (cancelled) return;
        store().setMic('error');
        store().fail(e);
      }
    })();

    return () => {
      cancelled = true;
      setRecorder(undefined);
      if (opened) void opened.close();
      store().setMic('idle');
    };
  }, [key]);

  useEffect(() => {
    if (!recorder || !personId) return;
    recorder.beginTake(personId);
    return () => recorder.endTake();
  }, [recorder, personId, attempt]);

  return { restart: () => setKey((k) => k + 1) };
}

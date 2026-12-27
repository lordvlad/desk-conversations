// Browser-smoke helper (not shipped): registers a keyless "energy" engine in the dev page via window.__dc (needs
// localStorage dc.debug=1). It "transcribes" every voiced stretch of a source as `<label> says <n>`, so the
// host-vs-guest source separation can be observed without provider keys. Evaluate this file's contents in the host tab.
(() => {
  const dc = window.__dc;
  if (window.__e2eEngine) return 'already';
  window.__e2eEngine = true;
  dc.registerEngine({
    id: 'e2e-energy',
    label: 'E2E energy engine',
    capabilities: () => ({
      streaming: true,
      interim: true,
      diarization: 'none',
      wordTimestamps: false,
      trackInput: true,
      maxConcurrentSessions: 8,
      auth: ['none'],
      backend: 'never',
      platforms: ['web'],
      offline: true,
      languages: 'dynamic',
    }),
    configSchema: { type: 'object', properties: {} },
    async open({ source, signal }) {
      const queue = [];
      let wake;
      let closed = false;
      const push = (e) => {
        queue.push(e);
        if (wake) wake();
      };
      let n = 0;
      let speaking = false;
      let quiet = 0;
      let seg = null;
      const off = source.subscribe((frame) => {
        let s = 0;
        for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
        const rms = Math.sqrt(s / frame.length);
        if (rms > 0.02) {
          quiet = 0;
          if (!speaking) {
            speaking = true;
            seg = 'seg' + ++n;
            push({ type: 'interim', segKey: seg, text: source.label + ' says ' + n + ' …' });
          }
        } else if (speaking && ++quiet > 25) {
          speaking = false;
          push({ type: 'final', segKey: seg, text: source.label + ' says ' + n });
        }
      });
      push({ type: 'status', state: 'live' });
      const close = async () => {
        closed = true;
        off();
        if (wake) wake();
      };
      signal.addEventListener('abort', close);
      return {
        close,
        events: {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                for (;;) {
                  if (queue.length) return { value: queue.shift(), done: false };
                  if (closed) return { value: undefined, done: true };
                  await new Promise((r) => (wake = r));
                }
              },
            };
          },
        },
      };
    },
  });
  dc.settingsStore.getState().update({ engineId: 'e2e-energy' });
  return 'registered';
})();

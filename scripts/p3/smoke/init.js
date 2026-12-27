/**
 * Browser smoke harness (P3): injected with `tab.addInitScript` before the app loads.
 *  - `navigator.mediaDevices.getUserMedia` returns a live stream fed by `__smoke.play(url)`: WAVs of the synthetic
 *    dataset (served by scripts/p3/smoke/dataset-server.ts) play into the app exactly like a microphone would.
 *  - `SpeechRecognition` is a scripted fake: `__smoke.scriptEngine(utterances, t0)` emits interim/final results with the
 *    Web-Speech-like lag of scripts/p3/sim-engine.ts (first interim = onset + 0.7 s, final = end + 0.6 s).
 * Everything else (VAD, embedder, fusion, retrain monitor, UI) is the real app code.
 */
(() => {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC({ sampleRate: 48000 });
  const dest = ctx.createMediaStreamDestination();
  const keepAlive = ctx.createConstantSource();
  keepAlive.offset.value = 0;
  keepAlive.connect(dest);
  keepAlive.start();

  const smoke = (window.__smoke = {
    ctx,
    recognizers: [],
    /** `{audioUrl, utterances, options}`: starts together with the next recognizer start */
    autorun: undefined,
    playing: [],
    buffers: new Map(),
    log: [],
    async load(url) {
      if (!smoke.buffers.has(url)) {
        const bytes = await (await fetch(url)).arrayBuffer();
        smoke.buffers.set(url, await ctx.decodeAudioData(bytes));
      }
      return smoke.buffers.get(url);
    },
    /** plays a WAV into the fake microphone; resolves with the performance.now() of the start */
    async play(url, { offsetSec = 0, durationSec } = {}) {
      await ctx.resume();
      const buffer = await smoke.load(url);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(dest);
      const at = performance.now();
      src.start(0, offsetSec, durationSec);
      smoke.playing.push(src);
      src.onended = () => (smoke.playing = smoke.playing.filter((s) => s !== src));
      return at;
    },
    stopAudio() {
      for (const s of smoke.playing) {
        try {
          s.stop();
        } catch {}
      }
      smoke.playing = [];
    },
    /** results of the engine for `utterances` ({text, t0, t1} in audio ms from `from`), emitted relative to `startedAt` */
    scriptEngine(utterances, { startedAt = performance.now(), fromMs = 0, onsetLag = 700, endLag = 600, every = 500 } = {}) {
      let resultIndex = 0;
      for (const u of utterances) {
        if (u.t1 <= fromMs) continue;
        const idx = resultIndex++;
        const words = u.text.split(/\s+/);
        const first = startedAt + (u.t0 - fromMs) + onsetLag;
        const last = startedAt + (u.t1 - fromMs) + endLag;
        const steps = Math.max(1, Math.floor((last - first) / every));
        for (let k = 1; k <= steps; k++) {
          const upto = Math.max(1, Math.round((words.length * k) / (steps + 1)));
          smoke.emit(first + ((last - first) * (k - 1)) / steps, idx, words.slice(0, upto).join(' '), false);
        }
        smoke.emit(last, idx, u.text, true);
      }
    },
    emit(atPerf, index, text, isFinal) {
      setTimeout(() => {
        const rec = smoke.recognizers.findLast((r) => r.running);
        if (!rec) return;
        const results = [];
        for (let i = 0; i < index; i++) results.push({ isFinal: true, length: 1, 0: { transcript: '', confidence: 0 } });
        results.push({ isFinal, length: 1, 0: { transcript: text, confidence: isFinal ? 0.9 : 0 } });
        const ev = new Event('result');
        ev.resultIndex = index;
        ev.results = results;
        rec.dispatchEvent(ev);
      }, Math.max(0, atPerf - performance.now()));
    },
  });

  navigator.mediaDevices.getUserMedia = async () => {
    await ctx.resume().catch(() => undefined);
    return new MediaStream(dest.stream.getAudioTracks().map((t) => t.clone()));
  };
  navigator.mediaDevices.enumerateDevices = async () => [
    { deviceId: 'smoke', kind: 'audioinput', label: 'Smoke microphone', groupId: 'smoke', toJSON() {} },
  ];

  class FakeRecognition extends EventTarget {
    constructor() {
      super();
      this.running = false;
      this.lang = 'en-US';
      smoke.recognizers.push(this);
    }
    start() {
      this.running = true;
      if (smoke.autorun) {
        // the scenario starts together with the engine, so engine time == audio time (like a live microphone)
        const { audioUrl, utterances, options } = smoke.autorun;
        smoke.autorun = undefined;
        void smoke.play(audioUrl, options).then((startedAt) => smoke.scriptEngine(utterances, { ...options, startedAt }));
      }
      setTimeout(() => {
        this.dispatchEvent(new Event('start'));
        this.dispatchEvent(new Event('audiostart'));
      }, 20);
    }
    stop() {
      this.abort();
    }
    abort() {
      if (!this.running) return;
      this.running = false;
      setTimeout(() => this.dispatchEvent(new Event('end')), 10);
    }
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
})();

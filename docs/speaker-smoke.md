# P3 browser smoke

Real app (production build under `/desk-conversations/`), real Silero VAD + WeSpeaker embedder (ORT in workers), real
fusion/retrain code. Only the inputs are synthetic: `scripts/p3/smoke/init.js` replaces `getUserMedia` (WAVs of the
synthetic dataset play into the app like a microphone) and `SpeechRecognition` (scripted results with the Web-Speech-like
lag of `scripts/p3/sim-engine.ts`; the scenario starts together with the engine so engine time == audio time).

```sh
BASE_PATH=/desk-conversations/ bun run build
BASE_PATH=/desk-conversations/ PORT=4173 bun scripts/serve-dist.ts &
PORT=4174 bun scripts/p3/smoke/dataset-server.ts &      # CORS server for /data/cache/dc/p3/dataset
# then drive Chromium: addInitScript(init.js); in the page `__smoke.play(url)` / `__smoke.autorun = {audioUrl, utterances, options}`
```

Screenshots in `docs/screenshots/p3/`:

| file | shows |
|---|---|
| `enroll-1-consent` … `enroll-5-summary` | "Who's here?" round: consent, people, live level/progress, quality feedback, summary |
| `enroll-6-similar-voice-warning` | cross-similarity warning (Ben re-recorded with Anna's voice) |
| `settings-voices-*` | Regulars: delete one / delete all (also withdraws consent) |
| `live-1`, `live-2` | confident / uncertain (dashed + runner-up chip) / low ("?" chip, grey, centred) bubbles; overlay `Anna 0.82 · Ben 0.15 · new 0.03` |
| `live-3`, `live-4` | bubble menu and the "Why this speaker?" inspector (evidence table per candidate) |
| `debug-1`, `debug-2` | debug panel: certainty timeline, rolling metrics, centroid cosine matrix, speakers table, export |
| `live-5` | recording moved to position B: unenrolled voice becomes cluster "Speaker 1" |
| `live-6` | retrain banner ("Unsure who is speaking: Anna ↔ Ben. Retrain briefly?") fired by the confused-pair trigger |
| `live-7*`, `live-8` | in-session quick round (one card per affected person, 6 s each) and the result |

Not exercised in the smoke: the provider-label ↔ speaker matrix (Web Speech has no diarization labels), German UI,
WebGPU execution provider (headless Chromium ran the wasm provider).

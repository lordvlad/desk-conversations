# Desk Conversations

Live captions for deaf and hard-of-hearing people. Open a URL, allow the microphone, and the speech around you
appears as readable, speaker-attributed chat bubbles. It is a zero-install PWA: free browser engines by default,
bring-your-own-key cloud engines and on-device models later, and an optional Capacitor Android app at the end.

**Live app:** <https://lordvlad.github.io/desk-conversations/>

## Screenshots

| Home | Bubbles, light | Bubbles, dark |
|---|---|---|
| <img src="docs/screenshots/home-light.png" alt="Home screen with participants, speech engine, appearance and a Start button" width="240"> | <img src="docs/screenshots/live-bubbles-light.png" alt="Live captions as speech bubbles in the light theme, each speaker named and colour-marked" width="240"> | <img src="docs/screenshots/live-bubbles-dark.png" alt="Live captions as speech bubbles in the dark theme" width="240"> |

| High contrast | Script | Big caption |
|---|---|---|
| <img src="docs/screenshots/live-bubbles-hc-dark.png" alt="Live captions in the high-contrast dark theme" width="240"> | <img src="docs/screenshots/live-script-light.png" alt="Live captions as a running script with speaker names" width="240"> | <img src="docs/screenshots/live-big-dark.png" alt="The current sentence in very large type" width="240"> |

The full design (goals, engines, speaker separation, data model, phases) is in [DESIGN.md](DESIGN.md). How the code is
organised and how to extend it by adding files is in [CONTRIBUTING-ARCH.md](CONTRIBUTING-ARCH.md).

## Status by phase

| Phase | Scope (DESIGN.md §12) | State |
|---|---|---|
| **P1 Core captioning** | PWA shell, audio bus, Web Speech engine, bubble UI, appearance + presets, de/en UI, Pages deploy | Done: installable offline PWA with service-worker cross-origin isolation (and a tested non-SAB fallback), audio bus (worklet resampler, shared/postMessage rings, level meters), Web Speech engine (auto-restart, `start(track)` with cloned track, on-device option), Home / Live / Participants / Settings / History screens, bubbles / script / big-caption modes, full appearance customization with presets (JSON import/export), light / dark / high-contrast themes and self-hosted dyslexia-friendly fonts, German + English UI that follows the browser language, opt-in history with crash-recovery buffer, export to TXT / Markdown / SRT / WebVTT / JSON, diagnostics panel, GitHub Pages workflow. |
| **P2 Cloud engines** | Deepgram, OpenAI, Azure, encrypted credential vault | Done (mock-tested): Deepgram Nova-3 streaming (key via WS subprotocol, diarization, keyterms), OpenAI Realtime transcription (ephemeral client secret minted with the user's key, no diarization), Azure Speech SDK (key + region, or Microsoft Entra ID via MSAL.js auth-code + PKCE **redirect**; real-time diarization via ConversationTranscriber), all behind `createResilientSession` (reconnect with replay, rollover). Key vault: WebAuthn-PRF passkey → PBKDF2 passphrase → acknowledged local key, lock on idle, delete keys. Engine cards: credential editor, 5 s **Test connection** (latency), where-audio-goes line, price × sources. Caveat: MSAL's redirect flow cannot use a memory cache, so the Entra tokens/refresh token are cached in the tab's sessionStorage (cleared when the tab closes); the vault holds the encrypted access token. |
| P3 Speaker separation | VAD, embedder, enrollment, attribution fusion | Done: Silero VAD + WeSpeaker embedder in workers (pinned, SHA-256-verified models), fusion attributor (enrolled profiles, co-occurrence, continuity, online clustering), "Who's here?" enrollment with encrypted Regulars, correction loop, certainty bubbles, debug panel, re-training suggestion + quick round. Numbers: [docs/speaker-eval-report.md](docs/speaker-eval-report.md); smoke: [docs/speaker-smoke.md](docs/speaker-smoke.md) |
| P4 Alerts & sources | Name alert, sound events, tab/system audio | Done: name-called alert (Double Metaphone en / Kölner Phonetik de, flash + vibrate), YAMNet sound events with per-category settings and transcript chips, "Remote call" mode (tab/system audio as "Remote" + mic as "Room"). Settings → Alerts |
| P5 QR guests | WebRTC guests, per-guest sessions | Done: `packages/rtc` (encrypted signaling over public Trystero strategies and/or a relay room, WebRTC data channel + audio track per guest, host approval, one engine session per guest, cross-talk de-duplication (shared capture clock, audio gating, fuzzy same-utterance detection with late retraction, off/normal/strict setting + debug list; `bun test packages/rtc/src/crosstalk.test.ts` prints before/after duplicate counts), live transcript view for guests with whole-session / from-join / nothing). Host: *Guests* panel on the live screen; guests open the QR link (`#join=…&k=…`). TURN servers: Settings → Advanced. Browser smoke helper: `packages/rtc/e2e/` |
| P6 Relay + more engines | Hono relay, more providers | Done: `relay/` (Hono on Bun and Cloudflare Workers: token mint, QR-room relay, Google gRPC proxy), AssemblyAI / Speechmatics / Gladia / Google Cloud STT engines, relay URL in Settings → Advanced (see [Relay](#relay-optional)) |
| P7 Local models | Whisper/Moonshine on WebGPU/WASM | Done: `whisper-local` engine (Transformers.js in a worker, WebGPU or WASM, voice-activity-chunked pseudo-streaming: Moonshine/Whisper-base live text, Whisper small / large-v3-turbo re-decode finished utterances, de/en and all Whisper languages, word timestamps), Settings → On-device models (tiers by device capability, explicit-consent download with sizes and progress, SHA-256-pinned revisions, Cache API + persistent storage, delete / verify, offline indicator). See [On-device models](#on-device-models) |
| P8 Android app | Capacitor shell, native engines | Done in `apps/android` (see [Android app](#android-app)): Capacitor 9 project, native speech recognizer, sherpa-onnx (+ native speaker clustering), native HTTP, Google gRPC streaming, playback capture, foreground service, Keystore vault key, haptics; CI builds the APK. Not yet exercised on a physical device |

## Using it

Open the live app in a current browser and start a session. The microphone permission is requested on first use.

| Browser | Captioning engine | Notes |
|---|---|---|
| Chrome / Edge (desktop, Android) | Web Speech API | Recommended. Audio is processed by the browser vendor's speech service. |
| Safari (macOS, iOS) | Web Speech API (`webkitSpeechRecognition`) | Works; recognition quality and stop/restart behaviour vary by OS version. |
| Firefox | none | Firefox does not implement speech recognition, so P1 cannot caption there. Cloud and local engines (P2, P7) will lift this. |

Deepgram gave the best results in testing and gives new accounts $200 of free credit. To set it up, open
Settings → Engines & keys → Deepgram → **Step-by-step guide: get a key** (English and German;
[source](apps/web/src/guides/en/deepgram.md)).

The first visit reloads the page once; that is the service worker taking over (see [Deploy](#deploy)). It happens once
per tab and is expected.

## Development

Requires [Bun](https://bun.sh) (CI pins the version in `.github/workflows/pages.yml`).

```sh
bun install
bun run dev        # http://localhost:3000, HMR; PORT=… overrides
bun test           # unit tests (bun:test, colocated *.test.ts)
bun run typecheck  # tsc --noEmit over apps, packages and scripts
bun run build      # production build into dist/ (BASE_PATH defaults to /)
```

`typecheck`, `test`, `dev` and `build` first run `scripts/gen.ts`, which generates the feature and locale barrels
(`apps/web/src/generated/`, gitignored) so that new features and locales are added by adding files only.

Local GitHub-Pages-like smoke test (sub-path, no custom headers, 404s for unknown paths):

```sh
BASE_PATH=/desk-conversations/ bun run build && BASE_PATH=/desk-conversations/ bun run serve:dist
# → http://localhost:4173/desk-conversations/
```

`serve:dist` deliberately sends **no** COOP/COEP headers. Run `crossOriginIsolated` in the browser console (or read
`getIsolationState()` from `apps/web/src/pwa/isolation.ts`, which feeds the diagnostics panel) and confirm it is
`true`: that proves the service worker provides isolation by itself, exactly as on Pages.

Worker and AudioWorklet modules: Bun's HTML bundler does not emit `new Worker(new URL(…, import.meta.url))` targets,
and `import.meta.url` is a `file://` URL under the dev server. Name such files `*.worker.ts` / `*.worklet.ts` anywhere
under `apps/web/src` or `packages/<pkg>/src`; they are bundled standalone to `workers/<name>.js` (dev server and
build alike) and loaded with `new URL('workers/<name>.js', document.baseURI)`. Small self-contained worklets may instead
be imported as text (`with { type: 'text' }`) and loaded from a Blob URL, as the PCM worklet does.

Developer handle: `localStorage.setItem('dc.debug','1')` and reload exposes `window.__dc` (transcript/settings/session stores) for manual debugging and browser smoke tests. Nothing is sent anywhere.

More screenshots of the display modes and themes are in [docs/screenshots](docs/screenshots).

`scripts/make-icons.ts` regenerates the PNG/SVG icons with headless Chrome; the results are committed.

## Deploy

GitHub Pages, built and deployed by `.github/workflows/pages.yml`: pushes to `main` run typecheck, tests and
`BASE_PATH=/desk-conversations/ bun run build`, then publish `dist/` with `actions/deploy-pages`. Pull requests only
build. The repository's Pages source must be set to **GitHub Actions**.

- **Base path.** The site lives at `/desk-conversations/`. `BASE_PATH` is written into `<meta name="dc-base">`
  (read with `appBasePath()`) and into the web manifest (`id`, `scope`, `start_url`, icon URLs). Every other URL in the
  output is relative, so `dist/` also works from the site root or any other sub-path; the build fails if it finds a
  root-absolute URL in the HTML or CSS. Routing is hash-based only (`#/live`, `#/settings`, `#join=…`) because Pages has
  no SPA fallback.
- **Service worker (`sw.js`, in the dist root).** Precaches every file of the build into `dc-shell-<VERSION>`, where
  `VERSION` is a short hash over all file paths and contents, so the cache name changes only when the build does.
  Older `dc-shell-*` caches are deleted on activation; the model cache `dc-models-v1` is never touched. The app is
  served cache-first and works offline after the first visit.
- **Cross-origin isolation without headers.** The audio bus uses `SharedArrayBuffer`, which needs
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy`. Pages cannot set headers, so the service
  worker re-serves every response with COOP `same-origin`, COEP `credentialless` and CORP `cross-origin` (the
  coi-serviceworker technique). `credentialless` keeps cross-origin model downloads and OAuth redirects working.
  Consequences:
  - The **first visit reloads once** after the worker takes control. A `sessionStorage` flag guarantees it never loops.
  - If the page is still not isolated afterwards (service workers disabled, some private modes, insecure context), the
    app runs in a **non-SAB fallback mode**. `getIsolationState()` reports the specific reason (`no-service-worker`,
    `sw-registration-failed`, `not-isolated-after-reload`, `insecure-context`) for the diagnostics panel
    (Settings → Advanced → Diagnostics).
  - When a new version is deployed, open tabs get a "reload to update" notice instead of silently mixing versions.
  - Debugging: `http://localhost:3000/?nosw` skips registration on localhost and unregisters existing workers.
- **Models are not hosted on Pages** (1 GB site / 100 MB file limits). They are downloaded on demand from pinned CDN
  URLs, verified by SHA-256 and cached in the Cache API.
- **OAuth redirect URIs** to register later: `https://lordvlad.github.io/desk-conversations/` and
  `http://localhost:3000/`.

## Relay (optional)

The app needs no backend. A small self-hosted relay (`relay/`, [docs](relay/README.md)) adds three things:
short-lived token minting for providers whose token endpoint blocks browser requests (Speechmatics today; AssemblyAI and
Gladia work directly, see DESIGN §3), a WebSocket room relay for QR guests on networks that block the public signaling
servers, and a WebSocket↔gRPC proxy for Google Cloud Speech-to-Text v2 (Bun target only). It never stores keys, audio or
messages. Put its URL into Settings → Advanced → Relay server and use *Test connection*.

One codebase, two targets:

- **Cloudflare Workers** (Durable Objects for rooms, no Google proxy):
  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lordvlad/desk-conversations/tree/main/relay)
  Afterwards set `ALLOWED_ORIGINS` to the origin that serves your PWA (default `https://lordvlad.github.io`). Details in [relay/WORKERS.md](relay/WORKERS.md).
- **Railway** (Docker, full feature set): create a service from this repository with **Root Directory = `relay`**; `relay/railway.json` selects the Dockerfile and the `/health` check. Set `ALLOWED_ORIGINS`.
  (A one-click Railway template button can only be created in the Railway dashboard by the repository owner: publish this service as a template and link it here.)
- **Render** (`relay/render.yaml` blueprint), **Fly.io** (`relay/fly.toml`), plain **Docker**, or `bun relay/src/bun.ts` on any host: see [relay/README.md](relay/README.md).

## Android app

`apps/android` wraps the same bundle in a [Capacitor](https://capacitorjs.com) 9 shell (package
`com.github.lordvlad.deskconversations`, app name "Desk Conversations" / "Tischgespräche" in
`res/values{,-de}/strings.xml`, minSdk 26, Kotlin plugins in `app/src/main/java/…`). The web side lives in
`apps/web/src/features/native-android` (bindings, `setPlatform`, engines, key provider) and
`native-android-ui` (permissions, model manager, playback capture button, background settings); both do nothing unless
`Capacitor.isNativePlatform()`.

| Plugin | What it does |
|---|---|
| `NativeSpeechRecognizer` | `SpeechRecognizer` / `createOnDeviceSpeechRecognizer` (API 31+), restarts itself after every end/error, beep suppression, language-pack check + download (API 33+) |
| `SherpaOnnxEngine` | sherpa-onnx streaming zipformer ASR plus an on-device speaker-embedding model and online clustering that feeds the attribution contract. Models are **not bundled**: after the user agrees (size + source host shown) they are downloaded into app storage, SHA-256 verified and resumable (`sherpaModels.ts`) |
| `CapacitorHttp` as `platform.http` | no CORS, so provider tokens are minted from the stored key without a relay |
| `GoogleStt` | native gRPC bidirectional stream to Speech-to-Text v2; sets `runtimeEnv.extra.nativeGoogleStt` |
| `PlaybackCapture` | `AudioPlaybackCapture` through MediaProjection (Android 10+) as an audio source of kind `playback`. Apps that opt out of capture and cellular calls stay silent |
| `ForegroundAudioService` | microphone (+ mediaProjection) foreground service with a notification, so capture survives screen-off |
| `SecureStore` | Android Keystore (AES-256-GCM, StrongBox/TEE where available) wraps the 32-byte credential-vault key |
| `Haptics` | vibration patterns and system effects |

Cross-origin isolation (needed for `SharedArrayBuffer`) is added natively to the app's own responses, so the service
worker is disabled inside the app. Permission prompts (microphone, notifications, screen capture) are explained in
German or English first and requested at the moment they are needed.

```sh
bun run android:sync      # BASE_PATH=/ web build into dist-android/ (the Pages build is untouched) + cap sync
bun run android:debug     # sync + ./gradlew assembleDebug  → apps/android/android/app/build/outputs/apk/debug/
bun run android:test      # Kotlin unit tests (JUnit, no device)
bun scripts/android.ts debug -PdcAbis=arm64-v8a,x86_64   # also an x86_64 build for emulators
```

Toolchain: JDK 21 (`JAVA_HOME`; the build driver falls back to a portable JDK under `/data/cache/dc/jdk`),
Android SDK with `platforms;android-37.0` and `build-tools;36.0.0` (`ANDROID_HOME`). Gradle caches follow
`GRADLE_USER_HOME`. Native libraries make the APK large; debug builds default to `arm64-v8a`.

### Release signing (GitHub Releases)

`.github/workflows/android.yml` builds on pull requests and `main` (unit tests + debug APK as a workflow artifact) and
on `v*` tags attaches an APK to the GitHub Release. Create the release key once and store it as repository secrets
(Settings → Secrets and variables → Actions); the repository owner does this, the workflow never creates keys:

```sh
keytool -genkeypair -v -keystore release.jks -storetype PKCS12 -alias deskconversations \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 release.jks     # → secret ANDROID_KEYSTORE_B64
# ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS (deskconversations), ANDROID_KEY_PASSWORD (= keystore password for PKCS12)
```

Keep `release.jks` and its passwords backed up: an update must be signed with the same key. Without
`ANDROID_KEYSTORE_B64` the tag build still succeeds but ships the **debug-signed** APK under a file name that says
`DEBUG-SIGNED-not-for-distribution`. Version name and code come from the tag (`v1.2.3` → `1.2.3`, `1002003`).

### Google Play (CI)

`.github/workflows/release.yml` builds a signed App Bundle (`bundleRelease`, arm64-v8a) and uploads it with
`apps/android/play/play-upload.ts` (Publishing API; service-account auth, no extra dependencies). The package name
`com.github.lordvlad.deskconversations` is permanent once the app exists in Play.

| Trigger | Result |
|---|---|
| push to `main` | internal testing track (or `PLAY_TEST_TRACK`), `versionName` `0.0.0-<sha>`, commit subject as release notes |
| tag `vX.Y.Z-<suffix>` (e.g. `v1.0.0-rc.1`) | internal testing track (repo variable `PLAY_TEST_TRACK` = `alpha`/`beta` for closed/open testing), environment `play-testing` |
| tag `vX.Y.Z` | production, environment `play-production` (required reviewer approves; optional variable `PLAY_ROLLOUT_FRACTION`, e.g. `0.2`, for a staged rollout) |
| Actions → *Release to Google Play* → Run workflow | builds the bundle and by default only **dry-runs** the upload (Play validates, nothing is released) |

The tag must be on `main`; an annotated tag's message (≤ 500 characters, en-US) becomes the release notes. `versionName` is the
tag without `v`; `versionCode` is `100 + run number`, so it only grows across all tracks. Secrets: `PLAY_UPLOAD_KEYSTORE_B64`,
`PLAY_UPLOAD_KEY_PASSWORD`, `PLAY_UPLOAD_KEY_ALIAS`, `PLAY_SERVICE_ACCOUNT_JSON`. Local check (needs the secrets' key files):
`PLAY_SERVICE_ACCOUNT_FILE=… bun apps/android/play/play-upload.ts --track internal --dry-run`. The store listing (texts in
`apps/android/play/store/{en-US,de-DE}`) is pushed with `bun apps/android/play/play-listing.ts --lang en-US --email <contact>`
(and `--lang de-DE`). The privacy policy is `apps/web/public/privacy.html`, published at
<https://lordvlad.github.io/desk-conversations/privacy.html>. Play Console declarations that have no API (data safety, content
rating, foreground-service types `microphone` and `mediaProjection` with a demo video, …) are listed in
[apps/android/play/CONSOLE.md](apps/android/play/CONSOLE.md).

## Architecture

```
apps/web/        React 19 + Mantine PWA (the product), service worker in src/sw.ts, PWA runtime in src/pwa/
packages/
  core/          domain types, runtime environment detection, model cache
  platform/      web / native capability seam
  audio/         worklets, ring buffers, source handles
  engines/       SttEngine interface + one adapter per provider (Web Speech today)
  analysis/      attribution, certainty (VAD / embedder later)
  store/         Dexie schema, transcript ops, export formats
scripts/         dev server, production build, dist server, icon generator
```

Later phases add files (engines, features, locales) rather than editing shared barrels; see
[CONTRIBUTING-ARCH.md](CONTRIBUTING-ARCH.md).

## On-device models

Engine `whisper-local` (`packages/engines/src/local/`, UI in `apps/web/src/features/engine-whisper-local/`) runs speech models on the device; audio never leaves it.

- **Tiers** (`tiers.ts`): *Light* (Moonshine tiny for English, Whisper base otherwise; WASM), *Balanced* (fast interim model + Whisper small re-decoding finished utterances; needs ≥4 GB and WebGPU or ≥4 cores), *Best accuracy* (Whisper large-v3-turbo q4 on WebGPU; needs ≥8 GB). Unsupported tiers are dimmed with the reason. Setting `localModels.tier` (`auto` picks the best downloaded set the device can run), `localModels.wordTimestamps`.
- **Hosting**: nothing is bundled. Model files come from Hugging Face at commits pinned in `packages/engines/src/local/manifest.json`, the ONNX Runtime WASM from jsDelivr at a pinned version. Every file is size- and SHA-256-checked while streaming into the Cache API (`dc-models-v1`); a mismatch stores nothing. Re-pin with `bun scripts/pin-models.ts` and review the diff.
- **Sizes** (download, binary MB, runtime 26 MB shared): Moonshine tiny 31, Moonshine base 64, Whisper base 76, Whisper small 313 (WASM) / 288 (WebGPU), Whisper large-v3-turbo 727 (WebGPU).
- **Pipeline** (`session.ts`): energy gate (or an injected `VoiceActivityLike`, e.g. P3's Silero) → `UtteranceSegmenter` (interim every 500 ms of speech, final after 650 ms of silence, long utterances split) → worker decodes → `TranscriptMerger` (interim→final replacement, overlap de-duplication, hallucination/loop cleanup).
- The WASM backend uses several threads only when the page is cross-origin isolated (the service worker provides that on the deployed site); otherwise it runs on one thread.

## Cost estimates

Paid engines (Deepgram, OpenAI, Azure, AssemblyAI, Speechmatics, Google; Gladia only with your own rate) show an estimate: the app meters the audio time each engine session is live (every guest microphone counts, pause and reconnect gaps do not) and multiplies it by a list price per engine/model/option. Prices live in `packages/engines/src/pricing.ts` with the vendor page and the date they were checked; a model without a published price shows no estimate. You can enter your own rate in Settings → Usage & costs, which also shows this month's total. Free tiers, discounts and taxes are not included. No provider usage/balance API is called (none is both browser-callable with the key this app stores and verifiable without a key).

## Privacy

- Local-first: no account, no telemetry, no backend. Transcript history is opt-in and stored in IndexedDB on the device; with history off, a crash-recovery buffer is wiped on clean exit.
- Audio goes only to the engine you selected, and the engine card says where (for Web Speech: the browser vendor's
  speech service).
- Cloud engine keys (from P2) are used directly from your device and encrypted at rest.
- Voiceprints (from P3) are biometric data: explicit consent, encrypted, never synced, delete-all button.
- Check local recording-consent rules before captioning other people.

## Licence

[0BSD](LICENSE).

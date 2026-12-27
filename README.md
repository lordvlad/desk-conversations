# Desk Conversations

Live captions for deaf and hard-of-hearing people. Open a URL, allow the microphone, and the speech around you
appears as readable, speaker-attributed chat bubbles. It is a zero-install PWA: free browser engines by default,
bring-your-own-key cloud engines and on-device models later, and an optional Capacitor Android app at the end.

**Live app:** <https://lordvlad.github.io/desk-conversations/>

The full design (goals, engines, speaker separation, data model, phases) is in [DESIGN.md](DESIGN.md). How the code is
organised and how to extend it by adding files is in [CONTRIBUTING-ARCH.md](CONTRIBUTING-ARCH.md).

## Status by phase

| Phase | Scope (DESIGN.md §12) | State |
|---|---|---|
| **P1 Core captioning** | PWA shell, audio bus, Web Speech engine, bubble UI, appearance + presets, de/en UI, Pages deploy | Done: installable offline PWA with service-worker cross-origin isolation (and a tested non-SAB fallback), audio bus (worklet resampler, shared/postMessage rings, level meters), Web Speech engine (auto-restart, `start(track)` with cloned track, on-device option), Home / Live / Participants / Settings / History screens, bubbles / script / big-caption modes, full appearance customization with presets (JSON import/export), light / dark / high-contrast themes and self-hosted dyslexia-friendly fonts, German + English UI that follows the browser language, opt-in history with crash-recovery buffer, export to TXT / Markdown / SRT / WebVTT / JSON, diagnostics panel, GitHub Pages workflow. |
| P2 Cloud engines | Deepgram, OpenAI, Azure, encrypted credential vault | Not started |
| P3 Speaker separation | VAD, embedder, enrollment, attribution fusion | The attribution contracts and certainty logic exist in `packages/analysis`; no audio models yet |
| P4 Alerts & sources | Name alert, sound events, tab/system audio | Not started |
| P5 QR guests | WebRTC guests, per-guest sessions | Not started |
| P6 Relay + more engines | Hono relay, more providers | Not started |
| P7 Local models | Whisper/Moonshine on WebGPU/WASM | Not started |
| P8 Android app | Capacitor shell, native engines | Done in `apps/android` (see [Android app](#android-app)): Capacitor 9 project, native speech recognizer, sherpa-onnx (+ native speaker clustering), native HTTP, Google gRPC streaming, playback capture, foreground service, Keystore vault key, haptics; CI builds the APK. Not yet exercised on a physical device |

## Using it

Open the live app in a current browser and start a session. The microphone permission is requested on first use.

| Browser | Captioning engine | Notes |
|---|---|---|
| Chrome / Edge (desktop, Android) | Web Speech API | Recommended. Audio is processed by the browser vendor's speech service. |
| Safari (macOS, iOS) | Web Speech API (`webkitSpeechRecognition`) | Works; recognition quality and stop/restart behaviour vary by OS version. |
| Firefox | none | Firefox does not implement speech recognition, so P1 cannot caption there. Cloud and local engines (P2, P7) will lift this. |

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

Screenshots of the display modes and themes are in [docs/screenshots](docs/screenshots).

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

## Android app

`apps/android` wraps the same bundle in a [Capacitor](https://capacitorjs.com) 9 shell (package
`io.github.lordvlad.deskconversations`, app name "Desk Conversations" / "Tischgespräche" in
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

## Privacy

- Local-first: no account, no telemetry, no backend. Transcript history is opt-in and stored in IndexedDB on the device; with history off, a crash-recovery buffer is wiped on clean exit.
- Audio goes only to the engine you selected, and the engine card says where (for Web Speech: the browser vendor's
  speech service).
- Cloud engine keys (from P2) are used directly from your device and encrypted at rest.
- Voiceprints (from P3) are biometric data: explicit consent, encrypted, never synced, delete-all button.
- Check local recording-consent rules before captioning other people.

## Licence

[0BSD](LICENSE).

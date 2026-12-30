# Desk Conversations — Live Captioning for Deaf & Hard-of-Hearing People

Working name. A zero-install web app that turns speech around the user into speaker-attributed, readable
chat bubbles in real time. It uses free browser and on-device engines by default, and bring-your-own-key
or OAuth cloud engines when quality matters. An optional Capacitor Android app adds native engines and
removes every remaining backend dependency.

## 0. Decisions log (from interview)

| Topic | Decision |
|---|---|
| Engine scope | **Speech-to-text only.** No TTS reply channel. |
| Settings | 1:1 face-to-face, small groups (3–6), lectures, remote calls |
| Speaker separation | **Hybrid**: single mic + diarization + voice enrollment; optional **join-by-QR** guests |
| Guest audio | Guest **streams audio to host** via WebRTC; host engine transcribes each guest stream separately |
| Guest transcript | Guests **see the live transcript by default**; host can disable it (per session, any time) |
| Providers (v1) | Web Speech, on-device Whisper/Moonshine, Deepgram/AssemblyAI/Speechmatics/Gladia, OpenAI/Azure/Google |
| Privacy | **Local-first**; transcript history opt-in (IndexedDB); keys encrypted at rest |
| Native | **Capacitor** wrapper of the same PWA (Android first, iOS later) |
| Language | One speech language per session, selectable |
| UI language | **German + English**; German if the browser's primary language is German, otherwise English; user-overridable (§7.5) |
| Extras | Name-called alert; non-speech sound events |
| Stack | **Bun** (runtime, bundler, dev server, backend) + **React** + **Mantine** |
| Hosting (v1) | **GitHub Pages**, built and deployed by GitHub Actions (§10.1) |

---

## 1. Goals / non-goals

**Goals**
- Open a URL and start captioning in under 5 s. No account, no install, no backend required for the default path.
- Pluggable STT engines behind one interface. The UI shows each engine's capabilities and limits.
- Make it obvious who is speaking: color, name, side, avatar. Reassign a speaker with one tap.
- Readability first. Every visual parameter can be customized and saved as a preset.
- Degrade gracefully. If one capability is missing (diarization, interim results, track input), the feature is reduced and the UI explains why; the app never breaks.

**Non-goals (v1)**
- TTS / type-to-speak, translation, multi-language auto-detection.
- Cloud sync and user accounts.
- Our own hosted STT. We never pay for or proxy users' audio by default.

---

## 2. Architecture overview

```mermaid
flowchart LR
  subgraph Host["Host device (PWA or Capacitor app)"]
    MIC[Mic / Tab audio / Guest tracks] --> AW[AudioWorklet<br/>16 kHz PCM fan-out]
    AW --> VAD[Silero VAD]
    AW --> EMB[Speaker embedder<br/>ONNX, worker]
    AW --> SED[Sound-event classifier<br/>YAMNet, worker]
    AW --> ENG[STT engine adapter]
    ENG --> ATTR[Attribution engine]
    VAD --> ATTR
    EMB --> ATTR
    ATTR --> STORE[(Transcript store<br/>Zustand + IndexedDB)]
    SED --> STORE
    STORE --> UI[Bubble UI<br/>React + Mantine]
    STORE --> ALERT[Alerts: name / sound]
  end
  ENG <-->|WSS / HTTPS| CLOUD[(Cloud STT)]
  ENG -.->|only for token minting / gRPC| BE[Optional Bun backend]
  GUEST[Guest phone<br/>browser, no install] -->|WebRTC Opus| MIC
  GUEST <-.->|signaling| SIG[Trystero public signaling<br/>or Bun relay]
```

**Layers**
1. **Audio sources.** Local mic, tab or system audio (remote calls), WebRTC guest tracks, and on native, call-playback capture.
2. **Audio bus.** One `AudioWorklet` per source. It resamples to 16 kHz mono PCM16/F32 and fans out to consumers through `SharedArrayBuffer` ring buffers. Cross-origin isolation (COOP/COEP) is required. GitHub Pages can't set headers, so the service worker injects them (§10.1). Without isolation, the bus falls back to `postMessage` copies.
3. **Analysis workers.** VAD, speaker embedding and sound events run locally on every engine, so diarization and alerts don't depend on the provider.
4. **Engine adapters.** One adapter per provider (§4).
5. **Attribution engine.** Merges provider speaker labels, VAD turns, embeddings, and source identity into `speakerId` (§5).
6. **Store + UI.** The store is an append-only segment log and the UI renders it as bubbles (§7).

---

## 3. Backend strategy: "none → optional → replaced by native"

Reality check per provider. Browsers cannot set an `Authorization` header on a WebSocket, CORS blocks
some token endpoints, and Google streaming is gRPC-only.

| Provider | Browser, no backend | How | Needs backend in web? | Android app |
|---|---|---|---|---|
| Web Speech API | ✅ | Chrome/Edge/Safari. On-device via `processLocally` (Chrome ≥139 desktop) | No | Native `SpeechRecognizer` instead |
| Whisper / Moonshine (WebGPU/WASM) | ✅ | transformers.js / onnxruntime-web in a worker | No | sherpa-onnx native (faster) |
| Deepgram (nova-3) | ✅ | WS subprotocol `["token", KEY]` (BYOK, user's own key in user's own browser) | No | Same, or a native WS with header |
| OpenAI Realtime transcription | ✅ | WS subprotocol `openai-insecure-api-key.<KEY>` or a client-secret | No | Same |
| Azure Speech | ✅ | Speech SDK for JS with key, or an **Entra ID OAuth** token (MSAL PKCE) | No | Same |
| AssemblyAI v3 streaming | ✅ | Needs a temporary token. **CORS verified (Chrome, origin `https://lordvlad.github.io`, bogus key): `POST https://token.assemblyai.com/v1/token` (key in `Authorization`, body `{product:"streaming",expires_in_seconds}`) is allowed, `Access-Control-Allow-Origin: *` also on the 404 invalid-key error, so errors are readable.** The older `GET streaming.assemblyai.com/v3/token` is blocked (`Failed to fetch`). WS: `wss://streaming.assemblyai.com/v3/ws?token=`. | No (relay mint only as fallback if the provider changes) | Native HTTP mints the token, no CORS |
| Speechmatics RT | ⚠️ | Needs a temp JWT (`POST mp.speechmatics.com/v1/jwts?type=rt`, `api_keys` is deprecated). **CORS verified (Chrome): the preflight passes (origin echoed) but the actual response carries no CORS header on errors** (a bogus key gives `Failed to fetch`). A valid key's 200 response was not exercised (no key here). A bad key and a CORS block look identical to the page | **Token-mint through the relay recommended**; the app tries direct first, falls back to the relay, and without a relay says "check the key or set a relay" | Native HTTP |
| Gladia live v2 | ✅ | `POST /v2/live` with `x-gladia-key` returns a WS URL. **CORS verified (Chrome): preflight allows `x-gladia-key`, `Access-Control-Allow-Origin: *`, the 401 invalid-key error is readable** | No | Native HTTP |
| Google Cloud STT v2 (Chirp) | ❌ | Streaming is gRPC only. OAuth via Google Identity Services | **Yes**: gRPC proxy | Native gRPC, no backend |

**Implications**
- **Default product needs no backend.** Web Speech, local models, Deepgram, OpenAI and Azure all work as a static PWA.
- **Optional backend `deskconv-relay`** (Bun + Hono, ~300 LOC) has three stateless jobs:
  1. `POST /token/:provider`: the client sends its own key over TLS and gets back a short-lived token. The key is **never stored or logged**.
  2. `WS /proxy/google`: a WebSocket↔gRPC bridge for Google STT that uses the user's OAuth access token.
  3. `WS /room/:id`: WebRTC signaling for QR guests. Only needed if the public signaling strategies are blocked, e.g. on corporate networks.
- **Hono** keeps one codebase deployable to Bun (self-host / Railway / Fly / Render) **and** Cloudflare Workers.
  Bun-only APIs are kept out of request handlers. Rooms use Durable Objects on Workers and an in-memory map on Bun.
  Caveat: Cloudflare Workers can't do outbound gRPC streaming reliably. **The Google proxy is Bun-only** and documented as such.
- **Android app makes the backend unnecessary.** CapacitorHttp has no CORS, so tokens are minted locally from the stored key. Google uses native gRPC.
  This matches the requirement that the web version may rely on browser engines while custom engines need the app.
- A **one-click deploy** button (Railway template, plus a Cloudflare "Deploy to Workers" button) is in the README. The relay URL can be set in Settings → Advanced.

---

## 4. STT engine abstraction

```ts
type Capability = {
  streaming: boolean;           // true realtime vs chunked
  interim: boolean;             // partial hypotheses
  diarization: 'none' | 'streaming' | 'chunked';
  wordTimestamps: boolean;
  trackInput: boolean;          // can consume an arbitrary MediaStream/PCM (needed for guests & tab audio)
  maxConcurrentSessions: number;// guests need N parallel sessions
  maxSessionMinutes?: number;   // e.g. AssemblyAI 180 → auto-rollover
  auth: ('none' | 'apiKey' | 'oauth')[];
  backend: 'never' | 'tokenMint' | 'proxy';
  platforms: ('web' | 'android' | 'ios')[];
  offline: boolean;
  languages: string[] | 'dynamic';
};

interface SttEngine {
  id: string;                         // 'webspeech' | 'whisper-local' | 'deepgram' | ...
  label: string;
  capabilities(env: RuntimeEnv): Capability;   // env = browser/native features detected at runtime
  configSchema: JSONSchema;           // drives a generated Mantine settings form (model, endpoint, region...)
  open(opts: {
    source: AudioSourceHandle;        // PCM ring buffer + MediaStreamTrack
    language: string;
    vocabulary?: string[];            // names, jargon → keyterm/boost/phrase lists
    credentials: Credential;
    signal: AbortSignal;
  }): Promise<SttSession>;
}

interface SttSession {
  events: AsyncIterable<SttEvent>;
  close(): Promise<void>;
}

type SttEvent =
  | { type: 'interim'; segKey: string; text: string; t0?: number; t1?: number; providerSpeaker?: string }
  | { type: 'final';   segKey: string; text: string; words?: Word[]; t0?: number; t1?: number; providerSpeaker?: string; confidence?: number }
  | { type: 'status';  state: 'connecting' | 'live' | 'reconnecting' | 'closed' }
  | { type: 'error';   fatal: boolean; message: string };
```

**Shared adapter behaviour**
- **Reconnect** with exponential backoff. Audio is buffered locally (≤10 s ring) during reconnection and replayed, so nothing is lost on a short network blip.
- **Session rollover** before `maxSessionMinutes` by overlapping two sessions for 2 s and deduplicating.
- **Vocabulary boosting**: participant names and user-defined terms map to Deepgram `keyterm`, AssemblyAI `keyterms_prompt`, Azure phrase lists, Speechmatics `additional_vocab`, and the OpenAI `prompt`.
- **Engine-specific notes**
  - *Web Speech*: Chrome stops after silence or about 60 s, so it auto-restarts on `end`. `start(track)` (Chrome ≥135, desktop only) enables tab audio and guest tracks. Feature-detect it and never call `start(undefined)`. Hand the recognizer a cloned track. On Android Chrome only the default mic is used, so Web Speech can't transcribe guests and the UI suggests another engine. There are no word timestamps; the app timestamps on `result` arrival and aligns with VAD turns.
  - *Local Whisper/Moonshine*: VAD-chunked pseudo-streaming. Moonshine (tiny/base) is used for low-latency interim text, and Whisper-small/turbo-q4 re-decodes finals on WebGPU. Models are cached in the Cache API; a first-run download (~40–250 MB) is shown with progress. Hidden on devices without WebGPU or with <4 GB RAM; those get Moonshine-tiny on WASM.
  - *OpenAI*: the realtime model has **no streaming diarization** (the `-diarize` model is file-only). Rely on local attribution or per-source sessions.
  - *Deepgram / AssemblyAI / Speechmatics / Gladia / Azure*: streaming diarization labels feed the attribution engine as one signal.

**Engine picker UX**: cards with capability badges ("offline", "speaker labels", "needs key", "needs relay",
"app only"), with incompatible ones dimmed and the reason shown. A *Test* button runs a 5 s loopback check of credentials and latency.

---

## 5. Speaker separation

### 5.1 Signals (strongest first)
1. **Source identity.** Each guest WebRTC track and the remote-call tab audio is a separate source with its own engine session, so attribution is exact.
2. **Enrolled voiceprints.** Embeddings captured in the pre-training round.
3. **Provider diarization labels.** Consistent within a session but anonymous (`0`, `1`, `A`).
4. **Online clustering** of local embeddings for people who didn't enroll.

### 5.2 Local pipeline
- **VAD**: Silero VAD v5 (ONNX, ~2 MB) in a worker, 30 ms frames. Produces speech regions and turn boundaries.
- **Embedder**: a WeSpeaker ResNet34 or ECAPA-TDNN ONNX model (~25 MB; a quantized ~7 MB variant on low-end devices). It computes a 192/256-d embedding per 1.5 s window with 0.75 s hop inside speech regions.
- **Matching**: cosine similarity against enrolled centroids, with thresholds calibrated during enrollment (each person's self-similarity vs. cross-similarity).
  - ≥ τ_accept: assign to that speaker.
  - Between τ_reject and τ_accept: assign but mark *uncertain* (dashed bubble border; threshold on the fused posterior, see §5.5).
  - < τ_reject for all: online agglomerative clustering creates "Speaker 3"; the user can name or merge it.
- **Fusion with provider labels**: keep a label↔speaker co-occurrence matrix weighted by embedding confidence. Once a provider label maps to a speaker with >0.8 posterior, trust the label for low-latency attribution. Embeddings still override on strong disagreement.
- **Interim bubbles** get a provisional speaker from the last VAD turn and are re-attributed when finalized. This is animated subtly; bubbles don't jump between sides.
- **Overlapping speech**: v1 attributes the segment to the dominant speaker and shows a small "overlap" marker. Separation models are out of scope.

### 5.3 Pre-training ("Who's here?") round
- Optional and skippable. Each person reads one displayed sentence (~8–10 s, phonetically varied, localized) or just talks freely while their card is highlighted.
- The app shows live quality feedback: level meter, "too quiet", "background noise", and done once there are ≥6 s of clean speech.
- It stores the centroid plus per-window embeddings, then computes cross-similarity for all enrolled people and warns when two voices are hard to tell apart ("Anna and Ben sound similar. Tap to correct during the conversation").
- **The user is enrolled too.** The user may have atypical speech; their profile can be marked "Me", which by default renders right-aligned or hidden.
- Profiles persist locally ("Regulars": family, colleagues) and can be reused across sessions. A voiceprint is biometric data, so it is stored encrypted, can be deleted per person, and is never uploaded.

### 5.4 Correction loop
- Tap a bubble, then pick the speaker → reassign. The option "this and following until speaker change" is the default.
- A correction adds the segment's embeddings to that speaker's profile (bounded online centroid update), so accuracy improves during a session.
- Merge or split speakers from the participants drawer.

### 5.5 Attribution certainty
Every attribution is a **ranked distribution over candidates**, not a single label.

```ts
type Candidate = {
  speakerId: string | 'new';       // 'new' = not any known/clustered speaker
  p: number;                       // fused posterior, Σp = 1 over candidates
  evidence: {
    source?: 'exact';              // guest track / tab audio → p = 1, nothing else computed
    profileCos?: number;           // mean cosine vs. enrolled centroid over the segment's windows
    providerLabel?: string;        // provider diarization label seen for this segment
    providerMapP?: number;         // P(speaker | providerLabel) from the co-occurrence matrix
    clusterDist?: number;          // distance to online cluster centroid (unenrolled speakers)
    continuity?: number;           // prior from previous turn and VAD gap length
    windows: number;               // embedding windows the segment spans (short turns → few → wider uncertainty)
  };
};
type Attribution = { candidates: Candidate[] /* sorted, top 4 kept */; top: string; p1: number; margin: number /* p1 − p2 */ };
```

- **Fusion**: a log-linear combination of the evidence terms. Each term is turned into a per-speaker log-likelihood:
  - **Profile cosine**: calibrated per speaker from the enrollment self- and cross-similarity distributions (a Platt-style sigmoid fitted at enrollment).
  - **Provider-label mapping**: uses that label's posterior from the co-occurrence matrix.
  - **Turn-continuity prior**: carries over from the previous turn.
  The sum is softmaxed over known speakers plus a `'new'` hypothesis with a fixed prior.
  Short segments (≤2 windows) are tempered toward uniform, so they honestly report low certainty.
- **Certainty states** (all thresholds user-tunable in Advanced):
  - `p1 ≥ 0.8` and `margin ≥ 0.3`: confident, normal bubble.
  - `0.55 ≤ p1 < 0.8` or `margin < 0.3`: **uncertain**, with a dashed border and the runner-up shown as a small avatar ("Ben?") for one-tap swap.
  - `p1 < 0.55`: **low**, neutral gray bubble with a "?" speaker chip. The bubble isn't placed on anyone's side, to avoid confidently wrong attribution.
- **Learning only from confident data**: online profile and cluster updates use segments with `p1 ≥ 0.9`, or segments manually corrected by the user. Low-certainty segments never update profiles, which prevents drift.
- **Debug view** (Settings → Advanced → *Attribution debug*, or long-press a bubble → *Why this speaker?*):
  - **Per-bubble inspector**: top-4 candidates with probability bars, the full evidence breakdown (each term's log-likelihood contribution), window count, and the thresholds in effect.
  - **Overlay mode**: every bubble shows `Anna 0.82 · Ben 0.15 · new 0.03` under its text.
  - **Session panel**: a live certainty timeline (p1 and margin per segment, threshold lines), the provider-label↔speaker co-occurrence matrix, the speaker-vs-speaker centroid cosine matrix (shows which pairs are confusable), and the rolling metrics behind the re-training trigger below.
  - **Export**: a debug JSON with per-segment attributions and evidence, but no audio. It's used for tuning thresholds and attaching to bug reports.

### 5.6 Re-training suggestion
- **Rolling metric**: over finalized, non-`source`-attributed segments, the app tracks a sliding window of the last 20 segments or 5 minutes, whichever is smaller. It tracks:
  - `lowRate`: the share of segments in the *uncertain* or *low* state;
  - `confusedPairs`: speaker pairs that are repeatedly each other's runner-up with `margin < 0.2`;
  - `corrections`: manual reassignments.
- **Trigger** (any of these; the cooldown is 10 min after a dismissal):
  1. `lowRate ≥ 0.4` in **two consecutive** evaluation windows. A single bad patch, like laughter or crosstalk, doesn't count.
  2. The same pair in `confusedPairs` ≥5 times within the window, which suggests **targeted** re-training of just those people.
  3. ≥3 manual corrections within 5 minutes.
  4. An unenrolled cluster ("Speaker 3") accumulates ≥60 s of speech, which suggests enrolling that person.
- **Cause check before suggesting**: if the noise floor or input level changed sharply at the time certainty dropped (e.g. phone moved, a fan was switched on), the app suggests *"Put the phone closer / reduce noise"* instead of, or in addition to, re-training.
- **UX**: a non-modal banner, never a dialog that covers captions. For example: *"Unsicher, wer spricht: Anna ↔ Ben. Kurz nachtrainieren?"* with **Now**, **Later**, and **Not this session**.
  - **Now** runs an **in-session quick round**. Captioning continues, and each affected person speaks ~6 s while their card is highlighted.
  - Those segments are attributed `manual` with p = 1 and added to the profile with **recency weighting** (new embeddings weigh more), so it adapts to the current room, mic position and voice.
  - Speakers not involved aren't asked.
- **Effect tracking**: after a re-training round, the debug panel shows `lowRate` before and after. If it doesn't improve within 5 minutes, the next suggestion recommends join-by-QR for the confused people instead of another re-training.

### 5.7 Join-by-QR guests
```mermaid
sequenceDiagram
  participant H as Host
  participant S as Signaling (Trystero / relay)
  participant G as Guest browser
  H->>H: create room id + 128-bit secret
  H->>G: QR: https://lordvlad.github.io/desk-conversations/#join=<room>&k=<secret>
  G->>G: name, color, mic permission (no install)
  G->>S: offer (encrypted with k)
  S->>H: offer
  H->>S: answer
  S->>G: answer
  G-->>H: WebRTC audio track (Opus, DTLS-SRTP)
  H->>H: open dedicated engine session for G's track
  H-->>G: live transcript over data channel (default on, host can disable)
```
- **Signaling without a backend** uses Trystero (WebRTC over Nostr/MQTT/BitTorrent-tracker public relays). SDP is encrypted with the room secret from the URL fragment, which never reaches any server. The self-hosted relay is a fallback.
- **NAT**: STUN is enough for same-Wi-Fi. Cellular or symmetric NAT needs TURN, so the relay settings accept TURN credentials (e.g. a Cloudflare Realtime TURN key). Without TURN the UI shows "guest couldn't connect: same Wi-Fi recommended".
- **Engine fan-out**: one session per guest. The engine card shows the cost multiplier ("4 sources × $0.0077/min"). Engines with `trackInput=false` or limited concurrency can't take guests and are flagged when guests join.
- **Cross-talk / bleed**: guest phones also hear other people, and so does the host mic. Several complementary layers (`packages/rtc`: `envelope.ts`, `similarity.ts`, `dedup.ts`, `bleedGate.ts`); the strength is a host setting (*Duplicate filter*: off / normal / strict) and every removal is listed with its reason in the guests drawer:
  1. **One capture clock.** VAD frames are stamped with the source's sample clock mapped to epoch time; engine event times are mapped through the engine's own time base (`Capability.timeBase`: `source` for cloud engines, `open` for on-device ones), so a guest who joins late lines up with the host mic. Remaining skew (network, jitter buffer) is learned per source pair from the envelope cross-correlation.
  2. **Audio gating before the engine** (`gateSource`): while another source is clearly louder *and* its envelope correlates with ours (same voice, just quieter) the engine hears digital silence; independent envelopes (real overlapping speech) keep it open. It improves recognition of the guest's own speech; cloud engines still stream the (silent) audio, so it does not reduce provider minutes.
  3. **Same-utterance detection** (`DedupFilter`): per segment, the louder source of the window owns it (whole window, first and last second must agree, ties go to the guest's own phone, then the longer text). A segment is bleed when its words are contained in what the owner transcribed in the window (order-preserving fuzzy alignment: ASR inflections, umlaut transliteration, substrings, split segments, words covered by two different owners) and/or the envelopes correlate. Short utterances need acoustic support.
  4. **Late retraction.** Segments are held (up to the owner's measured engine latency) while a louder correlated source has no text yet; if a copy was shown anyway, the owner's later text retracts it (`remove` transcript op → guests' views, exports and the recovery store follow).
  5. Guest getUserMedia uses `echoCancellation`, `noiseSuppression` and `autoGainControl` on.
  Offline check: `bun test packages/rtc/src/crosstalk.test.ts` runs a deterministic simulation (2–4 sources, bleed, skew, late join, wording variants, DE/EN, true overlap) and prints duplicates / false drops for the legacy gate and for the new filter.
- **Guest transcript view (default on)**:
  - The host broadcasts transcript operations over a WebRTC data channel: `append`, `update`, `finalize`, `reattribute`, `remove` (retracted cross-talk duplicates), `soundEvent`, and `participants` (names and colors).
  - On join, the guest gets a snapshot from the session start. In host settings, "Guests see: whole session / from their join time / nothing" defaults to whole session.
  - The guest renders with **their own** local appearance settings (theme, font, size, mode); only speaker names and colors come from the host.
  - If the host turns sharing off mid-session, guests get a `sharingDisabled` message, the view is cleared, and they see "Host paused transcript sharing". Turning it back on sends a new snapshot.
  - **Listener-only join**: a guest can join without a mic. The guest still shows up in the participant list but has no audio source. This covers hard-of-hearing guests who just want to read on their own phone.
  - Guests can't edit the transcript or reassign speakers; the host's transcript is authoritative. Guest-side alerts (name called, sound events) are computed locally on the guest from the received text and events.
  - Guests never store anything unless they choose "Save copy" at session end; the host's privacy settings are shown to them.

---

## 6. Audio sources by scenario

| Scenario | Web | Android app |
|---|---|---|
| 1:1 table | Mic (single source) + enrollment | Same; native SpeechRecognizer or sherpa-onnx |
| Group 3–6 | Mic + diarization + enrollment; QR guests for exactness | Same |
| Lecture | Mic. Optionally a lecturer's phone as QR guest (clip-on mic substitute). Long-session hardening | Foreground service, screen-off capture |
| Remote call (desktop) | `getDisplayMedia({audio:true})` tab audio (Chrome/Edge) or system audio (Windows/ChromeOS) as source "Remote" + mic as "Room" → two sessions | n/a |
| Remote call (phone) | Not possible in browsers | `AudioPlaybackCapture` (Android 10+) via MediaProjection. **Limits**: apps that opt out of capture and cellular calls cannot be captured. Speakerphone + mic is the fallback |

**Long-session hardening**: Screen Wake Lock API, audio keep-alive, reconnect/rollover (§4), a virtualized
transcript list, and IndexedDB writes batched every 2 s so the store survives a tab crash or reload.

---

## 7. UI / UX

### 7.1 Screens
1. **Home**: big *Start* button, last-used engine & preset, "Who's here?" (enroll), "Invite by QR", history (if enabled).
2. **Live view**: transcript, a minimal top bar (engine status dot, latency, source meters, pause), and a bottom bar (participants, appearance quick-panel, alerts).
3. **Participants drawer**: name, color, avatar or emoji, side (left/right/center), enrolled ✓, merge/split, "Me".
4. **Settings**: Engines & keys · Appearance · Alerts · Privacy & storage · Advanced (relay URL, TURN, audio constraints, debug overlay).
5. **History** (opt-in): list, search, export TXT/Markdown/SRT/WebVTT/JSON, delete.

### 7.2 Display modes
- **Chat bubbles** (default): per-speaker color and side, name label at the start of each turn.
- **Script**: `Name: text` lines, dense, good for lectures.
- **Big caption**: the last 1–3 lines in huge type at the bottom, full-screen. Good for glancing at a phone propped on a table.
- **Flip view** (dropped from extras; easy to add later): mirror the screen for the person opposite.

### 7.3 Appearance customization (all persisted as named presets; import/export as JSON)
| Setting | Range / options |
|---|---|
| Theme | Light / Dark / System / High-contrast light / High-contrast dark (WCAG AAA preset) |
| Font family | Atkinson Hyperlegible (default), system, Inter, Lexend, OpenDyslexic, monospace, *custom Google Font / local file* |
| Text size | 14–120 px slider + pinch-to-zoom in live view |
| Line height / letter spacing / weight | sliders |
| Bubble style | rounded / square / borderless / outline; padding; max width %; corner radius |
| Speaker colors | auto palette (color-blind-safe Okabe-Ito default) or per speaker; colored edge on a light tint (default), filled bubble or accent bar |
| Background | solid, gradient, image (local), opacity |
| Interim text | italic / 60% opacity / underline-dotted / hidden until final |
| Low-confidence words | optional wavy underline |
| Timestamps | off / per turn / per bubble |
| Auto-scroll | always / pause when scrolled up (with "jump to live" chip) |

Implementation: Mantine `MantineProvider` with a generated theme. Appearance settings map to CSS variables
(`--dc-font-size`, `--dc-speaker-3-bg`, …) so live changes don't re-render the transcript tree.
Respects `prefers-color-scheme`, `prefers-reduced-motion` and `prefers-contrast`.

### 7.4 Alerts
- **Name called**: matches the user's name and aliases on interim and final text using phonetic matching (Double Metaphone for EN, Kölner Phonetik for DE, normalized fuzzy otherwise). It reacts on **interim** text for speed, then:
  - full-screen color flash (configurable color, ≤3 Hz, respecting reduced-motion and photosensitivity limits),
  - `navigator.vibrate` pattern (Android only; iOS web has no vibration),
  - the bubble is highlighted.
- **Sound events**: YAMNet (521 AudioSet classes) in a worker runs on every source regardless of engine. Classes are grouped into user-facing categories with per-category toggles: *Doorbell/knock, Alarm/siren/smoke detector, Phone ringing, Baby crying, Dog barking, Laughter, Applause, Music, Speech in another room*. Events appear as inline system chips in the transcript ("🔔 Doorbell") plus optional flash or vibration for urgent categories (alarm, siren). The confidence threshold and hold time are per category to avoid spam.

### 7.5 UI localization
- **Locales**: `de`, `en`. **Detection**:
  1. An explicit user choice (Settings → Language: *Automatic / Deutsch / English*) wins. It's stored in `localStorage` so it applies before IndexedDB opens.
  2. Otherwise the browser's **primary** language (`navigator.language`, e.g. `de-AT`, `de-CH`) is used: a `de` prefix means German, anything else means English.
  The guest page uses the same rule on the guest's own browser.
- **UI language and speech language are independent.** A new session defaults its speech language to the UI locale's region variant (`de-DE` / `en-US`), and it can be changed per session. Changing the UI language never changes a running session.
- **Library**: `i18next` + `react-i18next` with catalogs bundled per locale (`locales/en.json`, `locales/de.json`). English is the source of truth and `fallbackLng: 'en'`. Plurals and interpolation use i18next's ICU-compatible format. Keys are type-checked through a generated `Resources` type, so a missing or typo'd key fails `tsc`.
- **CI check**: a test asserts the `de` key set equals the `en` key set, so a German string can't silently go missing.
- **Scope of localized content**: all UI chrome, engine capability badges and error messages, sound-event category names, enrollment reading sentences (phonetically varied per *speech* language, not per UI language), alert texts, export headers, and the guest join page.
  Dates and times use `Intl.DateTimeFormat` with the UI locale; Mantine's date locale comes from dayjs `de`/`en`.
- **Accessibility**: `<html lang>` tracks the UI locale for screen readers. Transcript bubbles carry `lang` = the session's speech language.
- **Style**: German UI uses informal "du", short labels, established German terms over anglicisms ("Untertitel", not "Captions"), and gender-neutral wording where it stays readable ("Sprechende").

---

## 8. Data model (IndexedDB via Dexie)

```ts
Session      { id, title, startedAt, endedAt?, language, engineId, engineConfigRef, presetId, participantIds[] }
Participant  { id, name, color, avatar?, side, isMe, aliases[], profileId? }
VoiceProfile { id, name, centroid: Float32Array, samples: Float32Array[] /* bounded */, tauAccept, createdAt, updatedAt }  // encrypted
Source       { id, sessionId, kind: 'mic'|'tab'|'guest'|'playback', participantId?, label }
Segment      { id, sessionId, sourceId, speakerId?, providerSpeaker?, attribution: 'source'|'profile'|'provider'|'cluster'|'manual',
               candidates: Candidate[], p1, margin, text, words?: Word[], t0, t1, final, edited }
RetrainEvent { id, sessionId, at, trigger: 'lowRate'|'confusedPair'|'corrections'|'newCluster', speakerIds[], action: 'now'|'later'|'dismissed',
               lowRateBefore, lowRateAfter? }
SoundEvent   { id, sessionId, sourceId, category, label, confidence, t0, t1 }
Credential   { id, engineId, kind: 'apiKey'|'oauth', ciphertext, iv, createdAt, expiresAt? }  // encrypted
Preset       { id, name, appearance: AppearanceSettings }
```
- **Ephemeral by default.** With history off, sessions live in memory plus a crash-recovery buffer that is wiped on clean exit.
- **Secrets at rest**: AES-GCM with a key derived from a **passkey (WebAuthn PRF extension)** where supported, otherwise a PBKDF2 passphrase, otherwise (user-acknowledged) a non-extractable WebCrypto key in IndexedDB. On Android the key is wrapped by the Android Keystore.
- **OAuth**: Azure uses MSAL.js (auth-code + PKCE, scope `https://cognitiveservices.azure.com/.default`; the token is passed to the Speech SDK as `aad#<resourceId>#<token>`). Google uses Google Identity Services token client (scope `cloud-platform`), and the token is sent to the Google proxy (web) or native gRPC (app). Tokens stay in memory; refresh happens via silent re-auth.

---

## 9. Android (and later iOS) via Capacitor

Same React/Mantine bundle, plus a `NativeBridge` that registers extra engines and capabilities at runtime.

| Plugin | Purpose |
|---|---|
| `NativeSpeechRecognizer` | Android `SpeechRecognizer` / `createOnDeviceSpeechRecognizer` (API 31+). Handles continuous restart and suppresses beeps |
| `SherpaOnnxEngine` | Offline streaming Zipformer/Paraformer/Whisper **plus native speaker diarization and embeddings**. Best fully-offline option |
| `NativeHttp` (CapacitorHttp) | Token minting without CORS → **no relay needed** |
| `GoogleStt` | Native gRPC streaming client |
| `PlaybackCapture` | `AudioPlaybackCapture` for call/app audio (Android 10+) |
| `ForegroundAudioService` | Keeps capture alive with the screen off (long lectures); persistent notification |
| `SecureStore` | Keystore-backed key storage |
| Haptics | Richer vibration patterns for alerts |

**iOS later**: `SFSpeechRecognizer` / `SpeechAnalyzer` on-device, no playback capture (platform limit).
**Distribution**: Play Store + signed APK on GitHub Releases. The web build stays the primary channel.

---

## 10. Tech stack & repo layout

- **Bun**: package manager, test runner, dev server (`Bun.serve` HTML imports), production bundler (`bun build`), relay runtime.
- **React 19 + Mantine 8**: UI. **Zustand**: live state. **Dexie**: IndexedDB.
- **onnxruntime-web** (WebGPU → WASM fallback): VAD, embedder, YAMNet. **@huggingface/transformers**: Whisper/Moonshine.
- **Hono**: relay (Bun + Cloudflare Workers targets). **Trystero**: serverless signaling.
- **Service worker** (Workbox build step): offline app shell, model caching (Cache API with versioned keys).
- **Hosting**: static PWA on GitHub Pages for v1 (§10.1). Cloudflare Pages is a drop-in later option with real headers.

### 10.1 GitHub Pages specifics
- **Deploy**: GitHub Actions workflow runs `bun install`, then `bun test`, then `bun run build`, then `actions/upload-pages-artifact` and `actions/deploy-pages`. Pushes to `main` deploy; PRs only build.
- **Base path**: the site lives at `https://lordvlad.github.io/desk-conversations/` (repo `lordvlad/desk-conversations`; Pages source = GitHub Actions, enabled). The build takes `BASE_PATH=/desk-conversations/`, and all asset, worker, worklet and service-worker URLs are resolved relative to `import.meta.url` or the base. No absolute `/` paths.
- **Routing**: hash routing only (`#/live`, `#/settings`, `#join=…`), because Pages has no SPA fallback. A 404.html redirect hack isn't needed. Join secrets already live in the fragment.
- **Cross-origin isolation without headers**: the app's service worker re-serves same-origin responses with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` (the coi-serviceworker technique).
  - The first visit reloads once after the SW activates.
  - If isolation still fails (SW disabled, private mode quirks), the app runs in non-SAB fallback mode and shows it in Settings → Advanced → Diagnostics.
  - `credentialless` keeps cross-origin model CDN fetches and OAuth working; the OAuth redirect flow is used, not popups.
- **Size limits**: Pages caps sites at 1 GB and files at 100 MB, so **ML models aren't hosted on Pages**. They're fetched on demand from the Hugging Face CDN (CORS-enabled, versioned URLs pinned in a manifest with SHA-256), then cached in the Cache API. Small models (Silero VAD ~2 MB) may be bundled for offline-first.
- **OAuth redirect URIs**: register `https://lordvlad.github.io/desk-conversations/` (plus `http://localhost:3000/` for dev) in Entra ID and Google Cloud.
- **Relay origin allowlist**: the relay's CORS allowlist defaults to the Pages origin.

```
apps/
  web/            React + Mantine PWA (the product)
  android/        Capacitor project (generated) + native plugins (Kotlin)
packages/
  engines/        SttEngine interface + one adapter per provider
  audio/          worklets, ring buffers, resampler, source handles
  analysis/       VAD, embedder, clustering, YAMNet, attribution fusion (workers)
  rtc/            QR rooms, Trystero/relay signaling, dominance gating
  store/          Dexie schema, crypto, export formats
relay/            Hono app: token mint, Google gRPC proxy (Bun only), room signaling; wrangler.toml + railway.json
```

---

## 11. Privacy & security

- No telemetry by default. The app never sends audio anywhere except the engine the user selected, and the engine card states where the audio goes ("Audio sent to Deepgram, US").
- BYOK keys are used directly from the user's device. This is acceptable because the user owns both the key and the device. The docs recommend provider-side key scoping and spend limits.
- Relay: stateless, logs no bodies or keys, open source and self-hostable. CORS is locked to the configured app origin.
- Guest join: the secret is in the URL fragment, rooms expire when the host ends the session, and the host approves each guest ("Anna wants to join").
- Voiceprints are biometric data: explicit consent at enrollment, encrypted, delete-all button, never synced.
- A *Recording consent* reminder banner (configurable) for jurisdictions requiring all-party consent.

---

## 12. Phased delivery

| Phase | Scope | Exit criterion |
|---|---|---|
| **P1 Core captioning** | PWA shell, audio bus, Web Speech engine, bubble UI, full appearance settings + presets, light/dark/HC, **de/en UI localization**, GitHub Pages deploy | Usable 1:1 captioning in Chrome/Edge/Safari, settings persist, UI follows browser language with override |
| **P2 Cloud engines** | Deepgram, OpenAI, Azure (key + Entra OAuth), encrypted credential vault, engine picker with capability badges, reconnect/rollover | 2 h session without loss on each engine |
| **P3 Speaker separation** | VAD, embedder, enrollment round, attribution fusion with candidate distributions, certainty states, attribution debug view, re-training suggestion + in-session quick round, correction loop, participants drawer | ≥90% turn attribution on a 3-person scripted test set; on a set with a deliberately swapped mic position, the re-training suggestion fires and the quick round restores ≥85% |
| **P4 Alerts & sources** | Name alert, YAMNet sound events, tab/system audio for remote calls (dual source) | Doorbell/alarm detected in test clips; remote+room split works |
| **P5 QR guests** | Trystero signaling, WebRTC audio, per-guest sessions, dominance gating, guest transcript view (default on, host toggle), listener-only join | 4 guests on same Wi-Fi, <5% duplicate segments; toggling sharing off clears guest views within 1 s |
| **P6 Relay + more engines** | Hono relay (Bun + Workers), AssemblyAI, Speechmatics, Gladia, Google (proxy), one-click deploy buttons | Each engine works from a static deploy + relay |
| **P7 Local models** | Whisper/Moonshine on WebGPU/WASM, model manager | Offline captioning on a mid-range laptop at ≤2 s latency |
| **P8 Android app** | Capacitor shell, native SpeechRecognizer, sherpa-onnx, native HTTP/gRPC, playback capture, foreground service | Play-internal-track build; all cloud engines without relay |
| P9 (later) | iOS app, history search, more UI locales, more languages for enrollment sentences | — |

---

## 13. Risks & open points

| Risk | Mitigation |
|---|---|
| Web Speech quality, stopping and platform variance (no `start(track)` on Android Chrome) | Auto-restart; clear capability badges; recommend cloud or local engines for groups and guests |
| Diarization errors on short turns and similar voices | Enrollment similarity warning, one-tap correction with online learning, QR guests for exactness |
| CORS on token endpoints (tested from a real browser with a bogus key, Dec 2026): AssemblyAI ✅ (new `token.assemblyai.com`), Gladia ✅, Speechmatics ❌ on responses (preflight ok), Deepgram `auth/grant` ❌ ("Origin is not allowed"; the engine uses the WS subprotocol instead), OpenAI `client_secrets` ✅ | Direct-first, relay token mint as fallback; Speechmatics effectively needs the relay in the web build; the native app bypasses CORS. Providers can change this, so the app always falls back |
| OpenAI streaming has no diarization; diarize model deprecated (Feb 2027) | Treat OpenAI as transcription-only; attribution is local |
| WebRTC through cellular NAT | TURN config field; "same Wi-Fi" guidance |
| Model download size for local engines | Tiered models, explicit download consent, Cache API persistence (`navigator.storage.persist()`) |
| Android capture restrictions for call audio | Document limits; speakerphone fallback |
| COOP/COEP breaks some third-party embeds (OAuth popups) | Use `credentialless` COEP; OAuth via redirect flow if popups fail |
| GitHub Pages can't set headers; SW-injected isolation needs a reload and can fail | One-time reload on first visit; non-SAB fallback path is a first-class, tested mode |

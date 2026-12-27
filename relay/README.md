# deskconv-relay

Optional, stateless backend for the desk-conversations PWA. The app works without it; deploy a relay only when you want:

1. **Token minting** – `POST /token/:provider` turns a user's own provider key into a short-lived browser token (needed where the provider's token endpoint has no CORS headers).
2. **Room signaling** – `WS /room/:roomId` forwards QR-guest WebRTC signaling when the public signaling strategies are blocked (corporate networks).
3. **Google STT proxy** – `WS /proxy/google` bridges the browser to Google Speech-to-Text v2 over gRPC (Bun only; Workers cannot do outbound gRPC streaming).

One Hono app (`src/app.ts`) runs on **Bun** (self-host, Docker, Railway, Render, Fly) and on **Cloudflare Workers** (Durable Objects for rooms; no Google proxy). The relay URL is configured in the app under Settings → Advanced.

## Endpoints

| Route | Purpose |
| --- | --- |
| `GET /health` | `{ok, name:'deskconv-relay', target:'bun'\|'workers', version, features:{tokens:[…], rooms, googleProxy}}` |
| `POST /token/:provider` | Mint a short-lived token (see below) |
| `GET /room/:roomId` (WebSocket) | Room fan-out; `roomId` must match `^[A-Za-z0-9_-]{8,128}$` |
| `GET /proxy/google` (WebSocket) | Google STT v2 bridge; `501 {error:{code:'unsupported'}}` when disabled / on Workers |

Errors are always `{"error": {"code", "message", "upstreamStatus"?}}`.

### `POST /token/:provider`

`Content-Type: application/json`, body `{"apiKey": "<the user's provider key>", ...params}`, at most 8 KB (else `413`). Invalid JSON → `400 invalid-json`, missing `apiKey` → `400 missing-api-key`, bad params → `400 invalid-params`, unknown provider → `404 unknown-provider`.

Success: `200 {"token": string, "expiresAt": <epoch ms>, "url"?: string}`.

Upstream failures: upstream 401/403 → `401 invalid-key`; 429 → `429 rate-limited`; other 4xx → `400 upstream-rejected`; 5xx, network error or the 10 s timeout → `502 upstream-unavailable`. `upstreamStatus` carries the provider's HTTP status when there was one. Two providers signal a bad key with a non-401 status (AssemblyAI `404 {"detail":"Invalid API key"}`, Deepgram `400 {"err_msg":"Invalid credentials."}`); both are reported as `401 invalid-key`.

| Provider | Params (all optional) | Upstream request | `url` returned |
| --- | --- | --- | --- |
| `assemblyai` | `expiresInSeconds` 1–600 (60), `maxSessionDurationSeconds` 60–10800, `region` `us`\|`eu` | `POST token[.us\|.eu].assemblyai.com/v1/token`, `Authorization: <key>`, `{product:'streaming', expires_in_seconds, max_session_duration_seconds?}` | `wss://streaming[.us\|.eu].assemblyai.com/v3/ws` |
| `speechmatics` | `ttl` 60–86400 (60), `region` `global`\|`eu`\|`us`\|`au` | `POST mp.speechmatics.com/v1/jwts?type=rt`, `Authorization: Bearer <key>`, `{ttl}` | `wss://<region>.rt.speechmatics.com/v2` (append `?jwt=<token>`) |
| `gladia` | `config` (object, the live-session init body, passed through unchanged) | `POST api.gladia.io/v2/live`, `x-gladia-key: <key>` | the session `url`; `token` is the session `id`; `expiresAt` is a conservative now+60 s (Gladia does not document the window) |
| `deepgram` | `ttlSeconds` 1–3600 (60) | `POST api.deepgram.com/v1/auth/grant`, `Authorization: Token <key>`, `{ttl_seconds}` | `wss://api.deepgram.com/v1/listen` |
| `openai` | `session` (object merged into `{type:'transcription'}`), `expiresInSeconds` 10–7200 (60) | `POST api.openai.com/v1/realtime/client_secrets`, `Authorization: Bearer <key>`, `{expires_after:{anchor:'created_at',seconds}, session:{type:'transcription',…}}` | – |

### `WS /room/:roomId`

- Every **text** message is relayed verbatim to all *other* peers of the room; nothing is inspected, stored or logged.
- Binary frames → close `1003`. Message > 64 KB (65 536 bytes) → close `1009`. The 17th peer → close `1013 room-full`. A peer from which nothing was received for 10 min (ping/pong does not count) → close `4000 idle-timeout`. Rooms vanish when empty; rooms are isolated from each other.
- Rooms live in the memory of one process: run **one instance** (Bun) or use the Durable Objects of the Workers target.

### `WS /proxy/google`

Browsers cannot set headers on WebSockets, so the first frame is JSON text:
`{"type":"start","accessToken","projectId","location","recognizer"?,"languageCodes":[…],"model","sampleRateHertz":16000,"interimResults"?,"phrases"?,"voiceActivityEvents"?}`.
Then binary frames = PCM16 LE mono; `{"type":"stop"}` ends audio. Server → client text frames: `{"type":"ready"}`, `{"type":"result","text","isFinal",…}`, `{"type":"error","message","code","fatal"}`. The user's OAuth access token is used only as per-call gRPC credentials toward `[<location>-]speech.googleapis.com:443`. See `src/google/` for the exact protocol; the vendored `speech_v2.proto` keeps the official field numbers.

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `https://lordvlad.github.io` | Comma-separated browser origins (exact match, no path). `*` = any origin |
| `PORT` | `8787` | Listen port (Bun target; Railway/Render/Fly set it for you) |
| `MAX_ROOM_PEERS` | `16` | Peers per room |
| `ROOM_IDLE_MS` | `600000` | Idle limit per peer |
| `MAX_MESSAGE_BYTES` | `65536` | Max room message |
| `GOOGLE_PROXY` | on | `0`/`false`/`off`/`no` disables `/proxy/google` (Bun only) |

Invalid numbers make the process exit at startup instead of silently falling back.

### CORS and origins

CORS uses the allowlist (preflight handled, `Vary: Origin`, methods `GET, POST, OPTIONS`, header `Content-Type`). Both WebSocket routes additionally answer `403` when a request carries an `Origin` header that is not on the list; requests without `Origin` (non-browser clients) pass.

The Capacitor/Android app does not need the relay for tokens (native HTTP has no CORS), but **if it uses rooms or the Google proxy through the relay, add its WebView origins**: `https://localhost` (Android default) and `capacitor://localhost` (iOS), e.g.

```
ALLOWED_ORIGINS=https://lordvlad.github.io,https://localhost,capacitor://localhost
```

## Privacy guarantees

- The provider key in a token request is sent to the provider **only** in the upstream request header. It is never stored, logged or echoed; upstream error bodies and fetch error texts are not forwarded (error messages are fixed strings). Upstream requests do not follow redirects, so a key cannot be bounced to another host.
- No request logging: there is no logger middleware and no `console` output of request data (the only output is a one-line startup banner).
- Room messages and Google audio/access tokens are relayed in memory only, never inspected, persisted or logged.
- The relay holds no secrets of its own: it needs no API keys, only the list of allowed origins.

## Run and deploy

### Bun host / local

```sh
bun install            # from the repo root (workspace) or inside relay/
bun relay/src/bun.ts   # or: cd relay && bun run start
curl localhost:8787/health
```

### Docker

The build context is `relay/` and the image installs its own dependencies (no lockfile needed):

```sh
docker build -t deskconv-relay relay/
docker run -p 8787:8787 -e ALLOWED_ORIGINS=https://lordvlad.github.io deskconv-relay
```

### Railway

Create a service from the repo with **Root Directory = `relay`**; `railway.json` selects the Dockerfile and `/health` as the health check. Set `ALLOWED_ORIGINS`. Railway injects `PORT`.

### Render

Use `relay/render.yaml` as the Blueprint file (it sets `rootDir: relay`, Docker runtime, `/health`). Render's free tier sleeps when idle; rooms are lost on restart.

### Fly.io

```sh
cd relay
fly launch --copy-config --no-deploy   # choose an app name
fly secrets set ALLOWED_ORIGINS=https://lordvlad.github.io   # or edit [env] in fly.toml
fly deploy
```

Keep a single machine (rooms are in memory).

### Cloudflare Workers

The Workers target (Durable-Object rooms, token minting, no Google proxy) is configured by `wrangler.toml` and documented in `WORKERS.md`:

```sh
cd relay && bunx wrangler deploy
```

## Development

```sh
cd relay
bun test      # token routes with mocked upstreams, CORS, room semantics on a real Bun server, Google bridge, …
bun run dev   # bun --watch src/bun.ts
```

Layout: `src/app.ts` (Hono app, `createApp(deps)`), `src/config.ts`, `src/tokens/*` (one file per provider), `src/rooms/policy.ts` (constants + the pure `RoomHub` shared by Bun and Workers), `src/bun.ts` (Bun entry), `src/google/*` (STT v2 bridge), `src/worker.ts` + `src/workers/*` (Workers entry).

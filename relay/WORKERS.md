# deskconv-relay on Cloudflare Workers

The same Hono app (`src/app.ts`) runs on Cloudflare Workers via `src/worker.ts`. Differences to the Bun target:

| Feature | Workers |
| --- | --- |
| `POST /token/:provider` | yes (plain `fetch` to the provider; keys are never stored or logged) |
| `WS /room/:roomId` | yes, one **Durable Object** (`RoomDO`) per room |
| `WS /proxy/google` | **no**: `501 {"error":{"code":"unsupported",…}}` (Workers cannot open outbound gRPC streams; use the Bun relay) |
| `GET /health` | `{"target":"workers","features":{"googleProxy":false,…}}` |

## Deploy

```sh
cd relay
bunx wrangler login            # once
bunx wrangler deploy           # or: bun run deploy:workers
```

`wrangler` is intentionally not a dependency of the workspace (it is large and only needed to deploy); `bunx` fetches it on demand. Local emulation with workerd: `bunx wrangler dev` (or `bun run dev:workers`).

"Deploy to Cloudflare" button (replace `<owner>/<repo>` with the GitHub repository, the Worker is the `relay/` subdirectory):

```
https://deploy.workers.cloudflare.com/?url=https://github.com/<owner>/<repo>/tree/main/relay
```

### Configuration (`wrangler.toml`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `https://lordvlad.github.io` | Comma-separated browser origins allowed by CORS and the WebSocket origin check; `*` = any. **Change it if you host the PWA elsewhere.** |
| `MAX_ROOM_PEERS` | `16` | Peers per room (the next one gets close code 1013 `room-full`) |
| `MAX_MESSAGE_BYTES` | `65536` | Larger message → close 1009 |
| `ROOM_IDLE_MS` | `600000` | A peer that sends nothing for this long → close 4000 `idle-timeout` |

Set them under `[vars]` (numbers are accepted) or in the Cloudflare dashboard (Settings → Variables). `PORT` and `GOOGLE_PROXY` are ignored on Workers.

The Durable Object migration uses `new_sqlite_classes`: SQLite-backed Durable Objects are the only kind the Workers **free plan** allows. The relay stores no room data: the only storage use is the object's alarm, which is deleted when the room empties.

## How rooms work

`src/workers/rooms.ts` forwards the WebSocket upgrade of `GET /room/:roomId` to `ROOMS.get(ROOMS.idFromName(roomId))`. `src/workers/room-do.ts` implements the room with the **WebSocket Hibernation API**, with the same semantics as the Bun `RoomHub` (`src/rooms/policy.ts`):

- text frames are relayed verbatim to every other peer; binary frames close the sender with 1003;
- the 17th peer is accepted and immediately closed with 1013 `room-full` (a close code can only be delivered over an accepted socket);
- a message above 64 KiB (UTF-8 bytes) closes the sender with 1009;
- idle sweep: every socket carries an attachment `{lastSeen}` updated on each message *received from it* (pings do not count); a Durable Object alarm closes sockets silent for `ROOM_IDLE_MS` with 4000 and re-arms itself for the next expiry; the alarm is deleted when the room is empty;
- an idle room hibernates (no duration billing); nothing is kept in memory across hibernation, peers are rediscovered with `state.getWebSockets()`.

Rooms are isolated because each id maps to a separate Durable Object. Room ids must match `^[A-Za-z0-9_-]{8,128}$` (checked by the app before the Durable Object is touched).

Message size: the platform accepts WebSocket messages up to 1 MiB; the relay's own 64 KiB cap is enforced in `RoomDO`.

## Type shims

`src/workers/cf.d.ts` declares only the Workers APIs the relay calls (`DurableObjectState`, `DurableObjectNamespace`, `WebSocketPair`, hibernation methods, `ResponseInit.webSocket`). `@cloudflare/workers-types` is not used because it redeclares the DOM globals the repo-wide `tsc` run relies on.

## Tests

- `bun test src/workers` runs `room-do.test.ts`: `RoomDO` against a fake `DurableObjectState` (fake hibernating sockets, attachments, alarm): fan-out excluding the sender, 16-peer cap, size/binary rules, idle sweep through the alarm, empty room, wake-up from attachments.
- `src/workers/workerd.live.test.ts` is skipped unless `RELAY_WORKERD_URL` is set. Against a local workerd:

  ```sh
  bunx wrangler dev --local --port 8799 --var ROOM_IDLE_MS:3000 &
  RELAY_WORKERD_URL=http://127.0.0.1:8799 RELAY_WORKERD_IDLE_MS=3000 bun test src/workers/workerd.live.test.ts
  ```

  It checks `/health`, `/proxy/google` 501 + CORS, the origin check, fan-out, room isolation, the 17th peer, binary rejection, the 64 KiB cap and the idle sweep over real WebSockets.

## Known platform caveats

- **Server-initiated closes can reach clients late on local workerd.** Hibernatable sockets closed by the server (idle sweep, 1013, 1009, …) are delivered to the client at once, but workerd [#7566](https://github.com/cloudflare/workerd/issues/7566) keeps the TCP connection open for about 10 s when the client never sent a data frame (and while the room stays busy), so a `close` event can fire up to ~10 s later in clients that wait for the server to end the connection (Node `ws`, Bun; Chromium ~2 s). The close code and reason are correct. Whether Cloudflare's production edge behaves the same was not verified.
- Since compatibility date 2026-04-07 the runtime no longer answers a peer's Close frame itself, so `webSocketClose` calls `ws.close()` explicitly. Do not remove it.

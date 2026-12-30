# Architecture & extension points

Read `DESIGN.md` for the product. This file is the contract for adding features **by adding files**.

```
apps/web/src/
  features/<id>/index.ts(x)     auto-imported side-effect modules; they call register*()
  locales/{en,de}/<ns>.json     auto-bundled i18n namespaces (de must mirror en)
  guides/{en,de}/<id>.md        setup guides, rendered to HTML at build time, shown at #/guide/<id> (images in public/guides/<id>/)
  ext/                          the registries (import everything from '../../ext')
  session/                      CaptionSession (capture → engine → attribution → transcript)
  state/                        zustand hooks (useTranscript, useSettings, useSessionStatus, useRoster)
  appearance/                   CSS-variable runtime (cssVars.ts documents every --dc-* var)
packages/
  core/       shared types (§8 data model, Candidate/Attribution §5.5), RuntimeEnv, newId, model cache
  platform/   `platform` (isNative, http, secureStorage, haptics, wakeLock); P8 swaps the impl
  audio/      AudioSourceHandle, worklet resampler → 16 kHz, SAB/postMessage rings, level meters
  engines/    SttEngine contracts, registry, resilient session helper, vocabulary, Web Speech
  analysis/   Attributor interface + registry (+ certainty helpers, default source attributor)
  store/      Dexie schema (all tables, v1), transcript op-log store, settings, crypto vault, export
```

No file listing features/locales needs editing: `bun scripts/gen.ts` (run by `dev`, `build`, `typecheck`, `test`)
generates `apps/web/src/generated/{features,i18n}.ts` (gitignored) from the directory contents.
Add a worktree-local feature = add `apps/web/src/features/<id>/index.ts` + `locales/{en,de}/<id>.json`.

Rules: strict TS, named exports only, every user-visible string via i18n (en **and** de, same keys and
`{{placeholders}}`), t0/t1 are **ms since session start**, appearance is applied through CSS variables (never
re-render the transcript for a style change), no absolute `/` URLs (Pages sub-path), hash routing only.
Tests only for real behaviour (algorithms, parsers, protocol adapters against recorded/mock frames).

## 1. Engines (`@dc/engines`) — P2, P6, P7, P8

```ts
// apps/web/src/features/engine-deepgram/index.ts
import { registerEngine } from '../../ext';
import { deepgramEngine } from '@dc/engines';      // add the adapter file under packages/engines/src/deepgram/
registerEngine(deepgramEngine);
```

An adapter implements `SttEngine` (`packages/engines/src/types.ts`): `capabilities(env, config?)`,
`configSchema`, `open({source, language, vocabulary, credentials, signal, config}) → SttSession`.
Cloud adapters should not hand-roll reconnect/rollover — build on `createResilientSession`:

```ts
import { createResilientSession, toDeepgramKeyterms, SttError } from '@dc/engines';
open: async (o) => createResilientSession({
  source: o.source, signal: o.signal, maxSessionMinutes: undefined,
  connect: async ({ emit, closed }, { attempt, generation }) => {
    const ws = new WebSocket(url, ['token', key]);
    ws.onmessage = (m) => emit({ type: 'final', segKey: '…', text: '…' });
    ws.onclose = () => closed();                       // non-fatal → backoff + replay of ≤10 s audio
    await opened(ws);
    return { send: (pcm) => ws.send(toPcm16(pcm)), close: async () => ws.close() };
  },
})
```

The engine appears in the picker automatically (`listEngines()`); badges come from `capabilityBadges`.
Credentials: `getCredential(engine.id)` / `saveCredential` from `@dc/store` (decrypted `Credential` is passed to
`open`). A credential editor / *Test* button is added with `registerEngineCardExtra` (§ 5).
Vocabulary formatters for each provider exist in `engines/src/vocabulary.ts`.

## 2. Attribution (`@dc/analysis`) — P3

```ts
import { registerAttributorFactory } from '../../ext';
registerAttributorFactory({ id: 'fusion', priority: 10, create: (ctx) => new FusionAttributor(ctx) });
```

`Attributor.attribute({segment, source, providerLabel, participants}) → {kind, speakerId?, attribution}`;
`Attribution`/`Candidate` per §5.5, build them with `buildAttribution()`, classify with `certaintyState()`.
The highest-priority factory that returns an attributor wins (default `source` attributor = priority 0).
`onCorrection(segmentIds, speakerId)` is called by the correction UI.

## 3. Capture session hooks — P3 (VAD/embedder taps), P4 (tab audio, alerts), P5 (guests)

```ts
import { registerSessionHook } from '../../ext';
registerSessionHook({
  id: 'tab-audio',
  onStart(session) {                                   // session: CaptionSession
    const off = onUserWantsTab(async () => {
      const handle = await createTabSource();          // @dc/audio
      await session.addSource(handle, { label: 'Remote', participantId: remoteId });
    });
    return off;                                        // cleanup on stop
  },
});
```

`CaptionSession` (`session/captionSession.ts`): `addSource/removeSource` (one engine session per source,
checked against `maxConcurrentSessions`), `pause/resume/stop`, `getHandle(sourceId)` (AudioSourceHandle: PCM
`subscribe`, `ring.shared` for workers, `onLevel`), `attributor`, `onStop(cb)`, `abort` (AbortSignal).
Status for UI: `useSessionStatus(s => s.phase | s.sources | s.latencyMs | s.error)`.
Guests (P5) forward **local** transcript ops: `transcriptStore.getState().subscribeOps((op, origin) => origin === 'local' && channel.send(op))`
and apply remote ones with `apply(op, 'remote')` (ops: append/update/finalize/reattribute/soundEvent/participants/snapshot/clear).

## 4. Live view slots — P3 banners/decorations, P4 alerts/overlays, P5 guest controls

```ts
// features/retrain/index.tsx
import { registerBanner, registerBubbleDecoration, registerBubbleAction, registerTopBarItem,
         registerBottomBarItem, registerOverlay } from '../../ext';
registerBanner({ id: 'retrain', order: 10, component: RetrainBanner });          // non-modal, above the transcript
registerOverlay({ id: 'name-flash', component: NameFlash });                      // full-screen layer
registerBottomBarItem({ id: 'alerts', order: 20, component: AlertsButton });
registerTopBarItem({ id: 'guests', component: GuestCount });
registerBubbleDecoration({
  id: 'runner-up', placement: 'after-text', component: RunnerUpChip,             // props: { segment, participant }
  visible: ({ segment }) => certaintyState(toAttribution(segment)) === 'uncertain',
  bubbleProps: ({ segment }) => ({ data: { certainty: 'uncertain' } }),          // CSS: [data-certainty=uncertain]{border-style:dashed}
});
registerBubbleAction({ id: 'why', labelKey: 'attribution:why', run: ({ segment, close }) => { open(segment); close(); } });
```

Slot components take no props (except decorations): use `useTranscript`, `useSessionStatus`, `getActiveSession()`.
Items are ordered by `order` (default 100) then `id`.

## 5. Settings sections, engine-card extras, home actions, participant actions, routes

```ts
import { registerSettingsSection, registerEngineCardExtra, registerHomeAction,
         registerParticipantAction, registerRoute } from '../../ext';
registerSettingsSection({ id: 'alerts', order: 25, titleKey: 'alerts:title', component: AlertsSettings });  // /settings/alerts
registerEngineCardExtra({ id: 'deepgram-key', engineIds: ['deepgram'], component: ({ engine }) => <KeyField engine={engine} /> });
registerHomeAction({ id: 'enroll', order: 10, component: WhosHereButton });
registerParticipantAction({ id: 'enroll-row', component: ({ participant }) => … });
registerRoute({ id: 'join', path: '/join', chromeless: true, component: JoinScreen });   // `#join=ROOM&k=SECRET` → /join, params in `query`
```

Built-in section orders: General 10, Engines 20, Appearance 30, Privacy 40, Advanced 50.

## 6. Settings & persistence

* User preferences: `settingsStore` (localStorage). Namespaced free-form values: `getExtra(key, fallback)` / `setExtra(key, value)` —
  no schema edits needed. Read in React with `useSettings(s => …)`.
* IndexedDB: schema **version 1 already contains every table** of §8 plus `keys`, `recovery`, `assets`. Do not bump
  the version for new tables concurrently; if a column index is needed coordinate one additive `version(2)`.
* Secrets: `saveCredential(engineId, cred)` / `getCredential(engineId)` (AES-GCM, non-extractable key via the
  default `KeyProvider`; P2 upgrades behind `setKeyProvider`). Voiceprints: `saveVoiceProfile` etc.
* Exports: `exportSession(bundle, 'txt'|'md'|'srt'|'vtt'|'json', { locale, labels })`.

## 7. Audio

`createMicSource / createTabSource / createTrackSource(track, {kind:'guest'|'playback', label})` →
`AudioSourceHandle` (16 kHz mono frames; `transport` is `'shared'` when `crossOriginIsolated`, else `'postMessage'`).
Workers (VAD, embedder, YAMNet) read `handle.ring.shared.buffer` through `SharedPcmRing.fromBuffer` when
`transport === 'shared'`, otherwise subscribe on the main thread and `postMessage` frames.

## 8. Platform (P8)

`import { platform } from '@dc/platform'` — `platform.http.fetch`, `platform.secureStorage`, `platform.haptics.vibrate`,
`platform.wakeLock.acquire()`. P8 provides a Capacitor `Platform` and calls `setPlatform()` before rendering; engines
that only exist natively register themselves with `registerEngine` and `platforms: ['android']`.
`extendRuntimeEnv({ extra: { … } })` lets native bridges add facts that `capabilities(env)` can read.

## 9. i18n

`apps/web/src/locales/{en,de}/<ns>.json`, `useTranslation('<ns>')`, cross-namespace `t('common:back')`.
`de` must have the same keys and `{{placeholders}}` as `en` (enforced by `i18n/catalogs.test.ts`).
German UI: informal "du", short labels, established German terms.

## 10. PWA / build

* `bun run dev` → http://localhost:3000, `bun run build` (honours `BASE_PATH`, default `/`), `bun run serve:dist`.
* Never fetch same-origin assets with absolute paths; use `new URL('x', document.baseURI)` or bundled imports.
* Models: `fetchModel({ id, version, url, sha256 })` from `@dc/core` (Cache API `dc-models-v1`, SHA-256 verified).
* Cross-origin isolation comes from the service worker (`src/sw.ts`); code must work in the non-isolated fallback too.

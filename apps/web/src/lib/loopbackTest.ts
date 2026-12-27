import type { Credential } from '@dc/core';
import type { AudioSourceHandle, PcmConsumer } from '@dc/audio';
import type { SttEngine, SttEvent } from '@dc/engines';

export const LOOPBACK_SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 320; // 20 ms, the audio bus frame size

export type LoopbackResult =
  | {
      ok: true;
      /** ms from starting the test until the engine reported `live` */
      connectMs: number;
      /** ms from starting the test until the first non-empty text; `undefined` when the clip produced none */
      firstTextMs?: number;
      /** concatenated finals (for display) */
      transcript: string;
    }
  | { ok: false; code: string; message: string };

export type LoopbackOptions = {
  engine: SttEngine;
  credentials: Credential;
  config: Record<string, unknown>;
  language: string;
  /** mono 16 kHz speech clip that is played into the engine in real time, followed by silence */
  clip: Float32Array;
  /** total length of the audio fed to the engine, default 5000 */
  durationMs?: number;
  /** give up when the engine isn't live after this long, default 10 000 */
  connectTimeoutMs?: number;
  /** after the audio ended, wait this long for trailing finals, default 3000 */
  drainMs?: number;
  signal?: AbortSignal;
  now?: () => number;
};

/** Parses a 16-bit PCM mono WAV (what `apps/web/public/audio/loopback-en.wav` is) into Float32. */
export function parseWav16(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  const tag = (o: number) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  if (buffer.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let offset = 12;
  let format: { channels: number; rate: number; bits: number } | undefined;
  while (offset + 8 <= buffer.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = { channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === 'data') {
      if (!format || format.channels !== 1 || format.bits !== 16 || format.rate !== LOOPBACK_SAMPLE_RATE) {
        throw new Error('loopback clip must be 16 kHz mono 16-bit PCM');
      }
      const n = Math.min(size, buffer.byteLength - body) >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(body + i * 2, true) / 0x8000;
      return out;
    }
    offset = body + size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}

/**
 * A synthetic audio source: delivers `clip` then silence as 20 ms frames in real time (wall-clock paced, catching up
 * when timers are late). Only the PCM `subscribe` surface is real — cloud engines that declare `loopbackTest` use
 * nothing else of an `AudioSourceHandle`.
 */
export function createClipSource(clip: Float32Array, durationMs: number, now: () => number = () => performance.now()): AudioSourceHandle & { start(): void; stopped: boolean } {
  const total = Math.round((durationMs / 1000) * LOOPBACK_SAMPLE_RATE);
  const consumers = new Set<PcmConsumer>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let t0 = 0;
  let sent = 0;
  const frame = new Float32Array(FRAME_SAMPLES);

  const pump = () => {
    const due = Math.min(total, Math.floor(((now() - t0) / 1000) * LOOPBACK_SAMPLE_RATE));
    while (sent + FRAME_SAMPLES <= due) {
      frame.fill(0);
      if (sent < clip.length) frame.set(clip.subarray(sent, Math.min(clip.length, sent + FRAME_SAMPLES)));
      for (const c of consumers) c(frame, sent);
      sent += FRAME_SAMPLES;
    }
    if (sent + FRAME_SAMPLES > total && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const handle = {
    id: 'loopback',
    kind: 'mic',
    label: 'Loopback test',
    sampleRate: LOOPBACK_SAMPLE_RATE,
    transport: 'postMessage',
    stopped: false,
    ended: false,
    paused: false,
    subscribe(cb: PcmConsumer) {
      consumers.add(cb);
      return () => void consumers.delete(cb);
    },
    onLevel: () => () => undefined,
    onEnded: () => () => undefined,
    pause() {},
    resume() {},
    start() {
      t0 = now();
      timer = setInterval(pump, 20);
    },
    async stop() {
      handle.stopped = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      consumers.clear();
    },
  };
  return handle as unknown as AudioSourceHandle & { start(): void; stopped: boolean };
}

/**
 * 5 s loopback check of credentials and latency (DESIGN §4 "Engine picker UX"): opens a real engine session, plays
 * the clip into it, and reports connect time and time to the first text. Resolves (never rejects).
 */
export async function runLoopbackTest(o: LoopbackOptions): Promise<LoopbackResult> {
  const now = o.now ?? (() => performance.now());
  const durationMs = o.durationMs ?? 5000;
  const abort = new AbortController();
  const onOuterAbort = () => abort.abort();
  o.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const source = createClipSource(o.clip, durationMs, now);
  const t0 = now();
  let connectMs: number | undefined;
  let firstTextMs: number | undefined;
  let fatal: { code: string; message: string } | undefined;
  const finals: string[] = [];
  let session: Awaited<ReturnType<SttEngine['open']>> | undefined;

  try {
    try {
      session = await o.engine.open({
        source,
        language: o.language,
        credentials: o.credentials,
        signal: abort.signal,
        config: o.config,
      });
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return { ok: false, code: err.code ?? 'unknown', message: err.message ?? String(e) };
    }
    const sess = session;

    let audioEnded = false;
    let started = false;
    const connectTimeout = o.connectTimeoutMs ?? 10_000;
    const drainMs = o.drainMs ?? 3000;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      if (connectMs === undefined) {
        fatal = { code: 'timeout', message: 'The engine did not connect in time' };
        finish();
      }
    }, connectTimeout);

    const onEvent = (ev: SttEvent) => {
      switch (ev.type) {
        case 'status':
          if (ev.state === 'live' && connectMs === undefined) {
            connectMs = now() - t0;
            if (!started) {
              started = true;
              source.start();
              setTimeout(() => {
                audioEnded = true;
                void sess.close().catch(() => undefined);
                deadline = setTimeout(finish, drainMs);
              }, durationMs);
            }
          }
          if (ev.state === 'closed' && audioEnded) finish();
          break;
        case 'interim':
        case 'final':
          if (ev.text.trim() !== '' && firstTextMs === undefined) firstTextMs = now() - t0;
          if (ev.type === 'final' && ev.text.trim() !== '') finals.push(ev.text.trim());
          break;
        case 'error':
          if (ev.fatal) {
            fatal = { code: ev.code ?? 'unknown', message: ev.message };
            finish();
          }
          break;
      }
    };

    const pump = (async () => {
      for await (const ev of sess.events) onEvent(ev);
      finish();
    })().catch((e) => {
      fatal ??= { code: 'unknown', message: String(e) };
      finish();
    });

    await done;
    if (deadline !== undefined) clearTimeout(deadline);
    abort.abort();
    await Promise.race([pump, new Promise((r) => setTimeout(r, 1000))]);
    if (fatal) return { ok: false, ...fatal };
    if (connectMs === undefined) return { ok: false, code: 'timeout', message: 'The engine did not connect in time' };
    return { ok: true, connectMs, ...(firstTextMs !== undefined ? { firstTextMs } : {}), transcript: finals.join(' ') };
  } finally {
    o.signal?.removeEventListener('abort', onOuterAbort);
    await source.stop();
    await session?.close().catch(() => undefined);
  }
}

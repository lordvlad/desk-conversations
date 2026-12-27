import type { PluginListenerHandle } from '@capacitor/core';
import type { RuntimeEnv } from '@dc/core';
import { AsyncChannel, SttError, type Capability, type JSONSchema, type OpenOptions, type SttEngine, type SttEvent, type SttSession } from '@dc/engines';
import { NativeSpeechRecognizer, type NativeSpeechRecognizerPlugin } from '../plugins/nativeSpeechRecognizer';
import { reasonMessage } from './reasons';

export const NATIVE_SPEECH_ENGINE_ID = 'native-speech';

const MAX_VOCABULARY = 100;

/**
 * Native recognizer error code → `SttError`/`SttEvent` code known to the UI (`errors:engine.*`).
 * `language-unavailable` (on-device pack missing) is the app's `language-not-installed`; codes without a dedicated
 * entry keep their own name and are shown through `errors:engine.unknown` with the message.
 */
const ERROR_CODE_MAP: Record<string, { code: string; message: string }> = {
  'not-allowed': { code: 'not-allowed', message: 'Microphone permission was denied' },
  'service-not-allowed': { code: 'service-not-allowed', message: 'The device speech service is not allowed to run' },
  'language-not-supported': { code: 'language-not-supported', message: 'This language is not supported by the device speech service' },
  'language-unavailable': { code: 'language-not-installed', message: 'The on-device language pack is not installed' },
  network: { code: 'network', message: 'Network problem in the device speech service' },
  busy: { code: 'busy', message: 'The device speech recognizer is busy' },
  'no-recognizer': { code: 'no-recognizer', message: 'No speech recognition service is installed on this device' },
  unknown: { code: 'unknown', message: 'Speech recognition failed' },
};

export function mapNativeSpeechError(code: string | undefined, message?: string): { code: string; message: string } {
  const mapped = ERROR_CODE_MAP[code ?? 'unknown'] ?? ERROR_CODE_MAP.unknown!;
  return { code: mapped.code, message: message || mapped.message };
}

const configSchema: JSONSchema = {
  type: 'object',
  properties: {
    preferOffline: {
      type: 'boolean',
      default: false,
      title: 'Prefer offline recognition',
      titleKey: 'engines:native-speech.config.preferOffline',
      description: 'Ask the device to use its on-device model when it has one for the language.',
      descriptionKey: 'engines:native-speech.config.preferOfflineHint',
    },
    onDeviceOnly: {
      type: 'boolean',
      default: false,
      title: 'Only on this device',
      titleKey: 'engines:native-speech.config.onDeviceOnly',
      description: 'Never send audio to a server. Needs Android 12 or newer and a downloaded language pack.',
      descriptionKey: 'engines:native-speech.config.onDeviceOnlyHint',
    },
    suppressBeep: {
      type: 'boolean',
      default: true,
      title: 'Mute the start sound',
      titleKey: 'engines:native-speech.config.suppressBeep',
      description: 'Silences the recognizer beep that otherwise plays at every restart.',
      descriptionKey: 'engines:native-speech.config.suppressBeepHint',
    },
  },
};

export type NativeSpeechDeps = {
  plugin?: Pick<NativeSpeechRecognizerPlugin, 'start' | 'stop' | 'addListener'>;
  /** monotonic ms clock, default `performance.now` */
  now?: () => number;
};

/** Android `SpeechRecognizer` as an STT engine. The recognizer owns the microphone, so only the default mic source works. */
export function createNativeSpeechEngine(deps: NativeSpeechDeps = {}): SttEngine {
  const plugin = deps.plugin ?? NativeSpeechRecognizer;
  const now = deps.now ?? (() => performance.now());

  return {
    id: NATIVE_SPEECH_ENGINE_ID,
    label: 'Android speech recognition',
    privacyKey: 'native-speech.privacy',
    capabilities(env: RuntimeEnv, config?: Record<string, unknown>): Capability {
      const wantsOffline = config?.preferOffline === true || config?.onDeviceOnly === true;
      return {
        streaming: true,
        interim: true,
        diarization: 'none',
        wordTimestamps: false,
        trackInput: false,
        maxConcurrentSessions: 1,
        auth: ['none'],
        backend: 'never',
        platforms: ['android'],
        offline: wantsOffline ? env.extra.nativeSpeechOnDevice === true : false,
        languages: 'dynamic',
      };
    },
    unavailableReason(env) {
      if (env.extra.probed !== true || env.extra.nativeSpeech !== false) return undefined;
      return {
        code: 'no-recognizer',
        message: reasonMessage('no-recognizer', 'This device has no speech recognition service. Install or enable Google or another speech service.'),
      };
    },
    configSchema,
    async open(opts: OpenOptions): Promise<SttSession> {
      if (opts.source.kind !== 'mic') {
        throw new SttError('track-input-unsupported', 'Android speech recognition can only listen to the device microphone');
      }
      if (opts.signal.aborted) throw new SttError('aborted', 'Session start was aborted');
      const cfg = opts.config ?? {};
      const session = new NativeSpeechSession(plugin, opts, now);
      await session.start({
        language: opts.language,
        preferOffline: cfg.preferOffline === true,
        onDeviceOnly: cfg.onDeviceOnly === true,
        suppressBeep: cfg.suppressBeep !== false,
        ...(opts.vocabulary?.length ? { vocabulary: opts.vocabulary.slice(0, MAX_VOCABULARY) } : {}),
      });
      return session;
    },
  };
}

/** The shared engine instance bound to the real plugin and runtime env. */
export const nativeSpeechEngine: SttEngine = createNativeSpeechEngine();

type StartOptions = Parameters<NativeSpeechRecognizerPlugin['start']>[0];

class NativeSpeechSession implements SttSession {
  readonly events: AsyncIterable<SttEvent>;
  private readonly channel = new AsyncChannel<SttEvent>();
  private readonly handles: PluginListenerHandle[] = [];
  private readonly openedAt: number;
  /** segKey → first-seen time (ms since open) for `t0` */
  private readonly segmentStart = new Map<string, number>();
  /** interim text not yet finalized, by segKey; finalized as is when the session closes */
  private readonly openSegments = new Map<string, Extract<SttEvent, { type: 'interim' }>>();
  private closed = false;
  private readonly onAbort = (): void => {
    void this.close();
  };

  constructor(
    private readonly plugin: Pick<NativeSpeechRecognizerPlugin, 'start' | 'stop' | 'addListener'>,
    private readonly opts: OpenOptions,
    private readonly now: () => number,
  ) {
    this.events = this.channel;
    this.openedAt = now();
  }

  private ms(): number {
    return Math.max(0, Math.round(this.now() - this.openedAt));
  }

  async start(startOptions: StartOptions): Promise<void> {
    try {
      // listeners first: the plugin may emit `status`/`result` before `start()` resolves
      this.handles.push(
        await this.plugin.addListener('result', (e) => {
          if (this.closed) return;
          const t = this.ms();
          if (!this.segmentStart.has(e.segKey)) this.segmentStart.set(e.segKey, t);
          const t0 = this.segmentStart.get(e.segKey);
          if (e.isFinal) {
            this.segmentStart.delete(e.segKey);
            this.openSegments.delete(e.segKey);
            if (!e.text.trim()) return;
            this.channel.push({
              type: 'final',
              segKey: e.segKey,
              text: e.text,
              t0,
              t1: t,
              ...(typeof e.confidence === 'number' && e.confidence > 0 ? { confidence: e.confidence } : {}),
            });
          } else if (e.text.trim()) {
            const interim = { type: 'interim', segKey: e.segKey, text: e.text, t0, t1: t } as const;
            this.openSegments.set(e.segKey, interim);
            this.channel.push(interim);
          }
        }),
        await this.plugin.addListener('status', (e) => {
          if (this.closed) return;
          if (e.state === 'closed') void this.close();
          else this.channel.push({ type: 'status', state: e.state });
        }),
        await this.plugin.addListener('error', (e) => {
          if (this.closed) return;
          const { code, message } = mapNativeSpeechError(e.code, e.message);
          this.channel.push({ type: 'error', fatal: e.fatal, message, code });
          if (e.fatal) void this.close();
        }),
      );
      this.opts.signal.addEventListener('abort', this.onAbort, { once: true });
      this.channel.push({ type: 'status', state: 'connecting' });
      await this.plugin.start(startOptions);
      if (this.opts.signal.aborted) await this.close();
    } catch (e) {
      await this.teardown();
      throw toSttError(e);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    await this.teardown();
    for (const seg of this.openSegments.values()) this.channel.push({ ...seg, type: 'final' });
    this.openSegments.clear();
    this.channel.push({ type: 'status', state: 'closed' });
    this.channel.close();
  }

  private async teardown(): Promise<void> {
    this.closed = true;
    this.opts.signal.removeEventListener('abort', this.onAbort);
    const handles = this.handles.splice(0);
    await Promise.all(handles.map((h) => h.remove().catch(() => undefined)));
    await this.plugin.stop().catch(() => undefined);
  }
}

function toSttError(e: unknown): SttError {
  if (e instanceof SttError) return e;
  const code = typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' ? e.code : undefined;
  const message = e instanceof Error ? e.message : undefined;
  const mapped = mapNativeSpeechError(code, message);
  return new SttError(mapped.code, mapped.message, { fatal: true, cause: e });
}

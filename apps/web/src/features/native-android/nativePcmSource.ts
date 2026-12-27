import type { PluginListenerHandle } from '@capacitor/core';
import { AudioPermissionError, NoAudioInputError, createTrackSource, type AudioSourceHandle } from '@dc/audio';
import { base64ToPcm16, pcm16ToFloat } from './pcm';
import { FEED_PROCESSOR_NAME, type FeedMessage } from './pcmFeedCore';
import { PlaybackCapture, type PlaybackCapturePlugin } from './plugins/playbackCapture';

export type PlaybackSourceOptions = {
  label?: string;
  id?: string;
  /** show the system screen-capture consent first (default). Pass `false` if the caller already did. */
  requestProjection?: boolean;
};

export type PlaybackSourceDeps = {
  plugin?: Pick<PlaybackCapturePlugin, 'isSupported' | 'requestProjection' | 'start' | 'stop' | 'addListener'>;
  createContext?: () => AudioContext;
  trackSource?: typeof createTrackSource;
  workletUrl?: () => URL;
};

/**
 * Captures what the phone is playing (AudioPlaybackCapture through MediaProjection) as an `AudioSourceHandle` of
 * kind `'playback'`. The native 16 kHz PCM chunks are pushed into a jitter-buffering AudioWorklet that feeds a
 * `MediaStreamAudioDestinationNode`; its track is wrapped by `createTrackSource`, so VAD, levels, rings and
 * engines see an ordinary source. `stop()` (or the plugin's `ended` event: projection revoked, stopped, error)
 * tears down the graph and stops the native capture.
 *
 * Rejects with `AudioPermissionError` when the user declines the capture consent and with `NoAudioInputError`
 * (`unsupported`) when the device cannot capture playback.
 */
export async function createPlaybackSource(opts: PlaybackSourceOptions = {}, deps: PlaybackSourceDeps = {}): Promise<AudioSourceHandle> {
  const plugin = deps.plugin ?? PlaybackCapture;
  const makeTrackSource = deps.trackSource ?? createTrackSource;

  if (!(await plugin.isSupported()).supported) {
    throw new NoAudioInputError('unsupported', 'Capturing audio playback needs Android 10 or newer');
  }
  if (opts.requestProjection !== false && !(await plugin.requestProjection()).granted) {
    throw new AudioPermissionError('Screen capture was declined, so playback audio cannot be captured');
  }

  const ctx = deps.createContext?.() ?? new AudioContext({ latencyHint: 'interactive' });
  const handles: PluginListenerHandle[] = [];
  let nativeStarted = false;
  let node: AudioWorkletNode | undefined;
  let dest: MediaStreamAudioDestinationNode | undefined;
  let handle: AudioSourceHandle | undefined;
  let torndown = false;
  let endedEarly = false;

  const teardown = async (): Promise<void> => {
    if (torndown) return;
    torndown = true;
    const listeners = handles.splice(0);
    await Promise.all(listeners.map((h) => h.remove().catch(() => undefined)));
    if (nativeStarted) await plugin.stop().catch(() => undefined);
    node?.port.close();
    node?.disconnect();
    for (const t of dest?.stream.getTracks() ?? []) t.stop();
    await ctx.close().catch(() => undefined);
  };

  try {
    void ctx.resume().catch(() => undefined);
    await ctx.audioWorklet.addModule((deps.workletUrl?.() ?? new URL('workers/nativePcmFeed.worklet.js', document.baseURI)).href);
    node = new AudioWorkletNode(ctx, FEED_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    dest = ctx.createMediaStreamDestination();
    node.connect(dest);
    const track = dest.stream.getAudioTracks()[0];
    if (!track) throw new NoAudioInputError('no-audio-track');

    const port = node.port;
    handles.push(
      await plugin.addListener('audio', (e) => {
        if (torndown) return;
        const samples = pcm16ToFloat(base64ToPcm16(e.pcm16Base64));
        const msg: FeedMessage = { type: 'pcm', data: samples };
        port.postMessage(msg, [samples.buffer]);
      }),
      await plugin.addListener('ended', () => {
        endedEarly = true;
        void handle?.stop();
      }),
    );
    await plugin.start();
    nativeStarted = true;

    const source = await makeTrackSource(track, { kind: 'playback', label: opts.label ?? 'Phone audio', ...(opts.id ? { id: opts.id } : {}) });
    const stopSource = source.stop.bind(source);
    // the handle is a plain object: extend its stop() so the native capture and the feed graph go down with it
    source.stop = async () => {
      await stopSource();
      await teardown();
    };
    handle = source;
    if (endedEarly) await source.stop();
    return source;
  } catch (e) {
    await teardown();
    throw e;
  }
}

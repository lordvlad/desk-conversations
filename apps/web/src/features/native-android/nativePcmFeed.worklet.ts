/**
 * AudioWorklet that plays PlaybackCapture PCM (16 kHz mono) into the audio graph. Built standalone to
 * `workers/nativePcmFeed.worklet.js` by scripts/lib/shell.ts and loaded from `nativePcmSource.ts`.
 * Receives `{type:'pcm', data: Float32Array}` / `{type:'reset'}` messages; the buffering logic lives in `pcmFeedCore.ts`.
 */
import { FEED_INPUT_RATE, FEED_PROCESSOR_NAME, PcmFeedPlayer, type FeedMessage } from './pcmFeedCore';

// AudioWorkletGlobalScope members that lib.dom does not declare
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class NativePcmFeedProcessor extends AudioWorkletProcessor {
  private readonly player = new PcmFeedPlayer(FEED_INPUT_RATE, sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<FeedMessage>) => {
      if (e.data.type === 'pcm') this.player.write(e.data.data);
      else this.player.reset();
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const channels = outputs[0];
    const first = channels?.[0];
    if (!channels || !first) return true;
    this.player.render(first);
    for (let c = 1; c < channels.length; c++) channels[c]!.set(first);
    return true;
  }
}

registerProcessor(FEED_PROCESSOR_NAME, NativePcmFeedProcessor);

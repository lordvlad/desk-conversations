/** Test harness: evaluates the worklet module source outside an AudioWorkletGlobalScope. */
import { PCM_WORKLET_SOURCE } from './worklet-source';

export type WorkletPort = { messages: { msg: any; transfer?: Transferable[] }[]; postMessage(msg: any, transfer?: Transferable[]): void };

export type WorkletModule = {
  Resampler: new (inRate: number, outRate?: number) => {
    process(input: Float32Array): Float32Array;
  };
  RingWriter: new (sab: SharedArrayBuffer, capacity: number, startCursor?: number) => {
    write(frame: Float32Array): void;
    cursor: number;
  };
  PcmProcessor: new (options?: { processorOptions?: Record<string, unknown> }) => {
    port: WorkletPort;
    process(inputs: Float32Array[][]): boolean;
  };
  FRAME_SAMPLES: number;
  RING_HEADER_INT32: number;
  PROCESSOR_NAME: string;
  registered: { name: string; ctor: unknown }[];
};

let loaded: Promise<WorkletModule> | undefined;

/** Imports the worklet source once, with stubbed AudioWorkletGlobalScope globals during evaluation. */
export function loadWorklet(): Promise<WorkletModule> {
  loaded ??= (async () => {
    const g = globalThis as Record<string, unknown>;
    const registered: { name: string; ctor: unknown }[] = [];
    g.AudioWorkletProcessor = class {
      port: WorkletPort = {
        messages: [],
        postMessage(msg, transfer) {
          this.messages.push({ msg, transfer });
        },
      };
    };
    g.registerProcessor = (name: string, ctor: unknown) => registered.push({ name, ctor });
    try {
      const url = `data:text/javascript;base64,${Buffer.from(PCM_WORKLET_SOURCE).toString('base64')}`;
      const mod = await import(/* @vite-ignore */ url);
      return { ...mod, registered } as WorkletModule;
    } finally {
      delete g.AudioWorkletProcessor;
      delete g.registerProcessor;
    }
  })();
  return loaded;
}

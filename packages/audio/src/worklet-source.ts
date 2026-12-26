import source from './worklet/pcm-processor.worklet' with { type: 'text' };

/** Source text of the self-contained PCM AudioWorklet module (see worklet/pcm-processor.worklet). */
export const PCM_WORKLET_SOURCE: string = source;
/** Name the module registers its processor under; must match `PROCESSOR_NAME` in the worklet source. */
export const PCM_PROCESSOR_NAME = 'dc-pcm-processor';

import { createStore } from 'zustand/vanilla';

/** Which segment the "Why this speaker?" inspector shows (`undefined` = closed). Exported so smoke tests can drive it. */
export type InspectorState = { segmentId: string | undefined };

export const inspectorStore = createStore<InspectorState>(() => ({ segmentId: undefined }));

export const openInspector = (segmentId: string): void => inspectorStore.setState({ segmentId });
export const closeInspector = (): void => inspectorStore.setState({ segmentId: undefined });

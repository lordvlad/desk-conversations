import { createStore } from 'zustand/vanilla';

/** Tiny transient confirmation ("Copied") shown by `TranscriptView`; usable from non-React code such as bubble actions. */
export type TranscriptToast = { message: string | undefined; seq: number };

export const transcriptToastStore = createStore<TranscriptToast>(() => ({ message: undefined, seq: 0 }));

let timer: ReturnType<typeof setTimeout> | undefined;

export function showTranscriptToast(message: string, durationMs = 2200): void {
  clearTimeout(timer);
  transcriptToastStore.setState((s) => ({ message, seq: s.seq + 1 }));
  timer = setTimeout(() => {
    timer = undefined;
    transcriptToastStore.setState({ message: undefined });
  }, durationMs);
}

/** Controls the "Assign to speaker" dialog (opened by the built-in bubble action, rendered by `TranscriptView`). */
export type AssignDialogState = { segmentId: string | undefined };

export const assignDialogStore = createStore<AssignDialogState>(() => ({ segmentId: undefined }));

export const openAssignSpeakerDialog = (segmentId: string): void => assignDialogStore.setState({ segmentId });
export const closeAssignSpeakerDialog = (): void => assignDialogStore.setState({ segmentId: undefined });

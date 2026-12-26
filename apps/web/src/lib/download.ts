export type DownloadableFile = { filename: string; mime: string; content: string | Blob };

/** Saves `content` as a file through a temporary object URL + anchor, revoked right after the click was dispatched. */
export function downloadFile({ filename, mime, content }: DownloadableFile): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // Safari/Firefox start the download asynchronously; revoking in the same task can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

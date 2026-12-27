/** Settings key (settingsStore extra, boolean): the session debug panel entry in the live bottom bar is shown. */
export const ATTRIBUTION_DEBUG_PANEL_KEY = 'attribution.debugPanel';

/** Hash route of the session debug panel (§5.5). */
export const ATTRIBUTION_ROUTE = '/attribution';

/** Embedder choices of `ATTRIBUTION_SETTINGS.embedder`. */
export const EMBEDDER_CHOICES = ['auto', 'fp32', 'int8'] as const;
export type EmbedderChoice = (typeof EMBEDDER_CHOICES)[number];

/** Centroid cosine at or above which two speakers are shown as confusable (debug panel, participants drawer). */
export const CONFUSABLE_COS = 0.5;

/**
 * Candidate i18n keys for an engine error code, most specific first:
 * `<engineId>:errors.<code>` (provider wording), `cloud:errors.<code>` (shared cloud-engine codes),
 * `errors:engine.<code>` (built-in codes). The first key that exists wins.
 */
export function engineErrorKeys(code: string, engineId: string | undefined): string[] {
  return [...(engineId ? [`${engineId}:errors.${code}`] : []), `cloud:errors.${code}`, `errors:engine.${code}`];
}

/** First existing key of {@link engineErrorKeys}, or `errors:engine.unknown` (which interpolates the raw message). */
export function resolveEngineErrorKey(code: string, engineId: string | undefined, exists: (key: string) => boolean): string {
  return engineErrorKeys(code, engineId).find(exists) ?? 'errors:engine.unknown';
}

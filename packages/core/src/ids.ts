/** Short, sortable-enough unique id (time prefix + random). */
export function newId(prefix = ''): string {
  const rnd = crypto.getRandomValues(new Uint8Array(8));
  let s = '';
  for (const b of rnd) s += b.toString(16).padStart(2, '0');
  return `${prefix}${Date.now().toString(36)}${s}`;
}

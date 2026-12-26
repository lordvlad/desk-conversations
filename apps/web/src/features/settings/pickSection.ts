import type { SettingsSectionDef } from '../../ext/settings';

/** The section to show: the URL's if it exists; otherwise the first on wide screens, none (= the list) on narrow ones. */
export function pickSection(
  sections: readonly Pick<SettingsSectionDef, 'id'>[],
  requested: string | undefined,
  wide: boolean,
): string | undefined {
  const hit = sections.find((s) => s.id === requested);
  if (hit) return hit.id;
  return wide ? sections[0]?.id : undefined;
}

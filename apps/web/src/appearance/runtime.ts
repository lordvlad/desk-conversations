import { useEffect, useState } from 'react';
import type { AppearanceSettings } from '@dc/core';
import { getAsset, settingsStore } from '@dc/store';
import { CUSTOM_LOCAL_FAMILY, appearanceToCssVars, appearanceToDataAttrs, mantineSchemeFor, resolveTheme, type ResolvedTheme } from './cssVars';

const mq = (q: string) => (typeof matchMedia === 'function' ? matchMedia(q) : undefined);

export function currentResolvedTheme(a: Pick<AppearanceSettings, 'theme'>): ResolvedTheme {
  return resolveTheme(a.theme, {
    prefersDark: !!mq('(prefers-color-scheme: dark)')?.matches,
    prefersMoreContrast: !!mq('(prefers-contrast: more)')?.matches,
  });
}

const objectUrls = new Map<string, string>();
async function assetUrl(id: string): Promise<string | undefined> {
  if (!id) return undefined;
  const hit = objectUrls.get(id);
  if (hit) return hit;
  const asset = await getAsset(id).catch(() => undefined);
  if (!asset) return undefined;
  const url = URL.createObjectURL(asset.blob);
  objectUrls.set(id, url);
  return url;
}

let loadedGoogle = '';
let loadedLocal = '';
async function ensureCustomFont(a: AppearanceSettings): Promise<void> {
  if (a.fontFamily === 'custom-google' && a.customGoogleFont.trim() && loadedGoogle !== a.customGoogleFont) {
    loadedGoogle = a.customGoogleFont;
    let link = document.getElementById('dc-google-font') as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement('link');
      link.id = 'dc-google-font';
      link.rel = 'stylesheet';
      document.head.append(link);
    }
    link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(a.customGoogleFont.trim()).replace(/%20/g, '+')}:wght@300..900&display=swap`;
  }
  if (a.fontFamily === 'custom-local' && a.customFontAssetId && loadedLocal !== a.customFontAssetId) {
    const asset = await getAsset(a.customFontAssetId).catch(() => undefined);
    if (!asset) return;
    loadedLocal = a.customFontAssetId;
    const face = new FontFace(CUSTOM_LOCAL_FAMILY, await asset.blob.arrayBuffer());
    await face.load();
    document.fonts.add(face);
  }
}

let seq = 0;
/** Writes the appearance onto `<html>` (CSS variables + data attributes). Safe to call often. */
export async function applyAppearance(a: AppearanceSettings): Promise<void> {
  const mine = ++seq;
  const root = document.documentElement;
  const theme = currentResolvedTheme(a);
  for (const [k, v] of Object.entries(appearanceToDataAttrs(a, theme))) root.setAttribute(k, v);
  root.style.colorScheme = mantineSchemeFor(theme);
  const apply = (bg?: string) => {
    const vars = appearanceToCssVars(a, bg);
    for (const k of [...root.style]) if (k.startsWith('--dc-') && !(k in vars)) root.style.removeProperty(k);
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  };
  apply();
  const [bg] = await Promise.all([a.backgroundType === 'image' ? assetUrl(a.backgroundImageAssetId) : undefined, ensureCustomFont(a).catch(() => undefined)]);
  if (mine === seq && bg) apply(bg);
}

/** Applies the current appearance now and on every change (settings or OS preference). Returns a disposer. */
export function startAppearanceRuntime(): () => void {
  const run = () => void applyAppearance(settingsStore.getState().appearance);
  run();
  const unsub = settingsStore.subscribe((s, p) => {
    if (s.appearance !== p.appearance) run();
  });
  const queries = ['(prefers-color-scheme: dark)', '(prefers-contrast: more)'].map(mq);
  for (const q of queries) q?.addEventListener('change', run);
  return () => {
    unsub();
    for (const q of queries) q?.removeEventListener('change', run);
  };
}

/** Resolved theme for React (re-renders on theme setting or OS preference changes). */
export function useResolvedTheme(): ResolvedTheme {
  const [theme, setTheme] = useState(() => currentResolvedTheme(settingsStore.getState().appearance));
  useEffect(() => {
    const update = () => setTheme(currentResolvedTheme(settingsStore.getState().appearance));
    update();
    const unsub = settingsStore.subscribe(update);
    const queries = ['(prefers-color-scheme: dark)', '(prefers-contrast: more)'].map(mq);
    for (const q of queries) q?.addEventListener('change', update);
    return () => {
      unsub();
      for (const q of queries) q?.removeEventListener('change', update);
    };
  }, []);
  return theme;
}

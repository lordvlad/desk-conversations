import type { ComponentType } from 'react';
import { createRegistry, type RegistryItem } from './registry';

export type RouteParams = Record<string, string>;
export type RouteProps = { params: RouteParams; query: URLSearchParams };

export type RouteDef = RegistryItem & {
  /** `/live`, `/history/:id`, `/settings/:section?`  (hash routes; `/` is home) */
  path: string;
  component: ComponentType<RouteProps>;
  /** render without the default page chrome (the screen draws its own bars) */
  chromeless?: boolean;
  /** i18n key (`ns:key`) for the document title / page header */
  titleKey?: string;
};

export const routes = createRegistry<RouteDef>();
export const registerRoute = routes.register;

export type ParsedHash = { path: string; query: URLSearchParams };

/**
 * `#/live?x=1` → { path:'/live', query }. Fragment-style deep links such as `#join=ROOM&k=SECRET`
 * (§5.7) map to path `/join` with the fragment parsed as the query, so a route registered at `/join`
 * receives them.
 */
export function parseHash(hash: string): ParsedHash {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (h.startsWith('/')) {
    const q = h.indexOf('?');
    const path = (q < 0 ? h : h.slice(0, q)).replace(/\/+$/, '') || '/';
    return { path, query: new URLSearchParams(q < 0 ? '' : h.slice(q + 1)) };
  }
  if (h === '') return { path: '/', query: new URLSearchParams() };
  const query = new URLSearchParams(h);
  const first = [...query.keys()][0];
  return { path: first ? `/${first}` : '/', query };
}

/** Matches `/history/:id` / optional `:section?` patterns. */
export function matchRoute(pattern: string, path: string): RouteParams | undefined {
  const p = pattern.split('/').filter(Boolean);
  const s = path.split('/').filter(Boolean);
  const params: RouteParams = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg.startsWith(':')) {
      const optional = seg.endsWith('?');
      const name = seg.slice(1, optional ? -1 : undefined);
      const val = s[i];
      if (val === undefined) {
        if (optional) continue;
        return undefined;
      }
      params[name] = decodeURIComponent(val);
    } else if (s[i] !== seg) return undefined;
  }
  return s.length > p.length ? undefined : params;
}

export function resolveRoute(
  list: readonly RouteDef[],
  hash: string,
): { route: RouteDef; params: RouteParams; query: URLSearchParams } | undefined {
  const { path, query } = parseHash(hash);
  for (const route of list) {
    const params = matchRoute(route.path, path);
    if (params) return { route, params, query };
  }
  return undefined;
}

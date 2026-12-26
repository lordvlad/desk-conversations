import { useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { resolveRoute, routes } from './routes';

const subscribeHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
export const useHash = () => useSyncExternalStore(subscribeHash, () => window.location.hash, () => '');

export function navigate(path: string, opts?: { replace?: boolean }): void {
  const target = `#${path}`;
  if (opts?.replace) history.replaceState(null, '', target), window.dispatchEvent(new HashChangeEvent('hashchange'));
  else window.location.hash = target;
}

export function useCurrentRoute() {
  const hash = useHash();
  const list = routes.useItems();
  return resolveRoute(list, hash);
}

export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a href={`#${to}`} {...rest}>
      {children}
    </a>
  );
}

/** Renders the matched route, or `fallback` for unknown hashes. */
export function RouteOutlet({ fallback }: { fallback: ReactNode }) {
  const match = useCurrentRoute();
  if (!match) return <>{fallback}</>;
  const C = match.route.component;
  return <C params={match.params} query={match.query} />;
}

// Addresses for the owner screens: /owner/today, /owner/inventory/:id and so on.
import { type AnchorHTMLAttributes, type ReactNode, useSyncExternalStore } from 'react';

export const BASE = '/owner';
export type Params = Record<string, string>;
export interface OwnerRoute {
  /** Below /owner, with :names for the parts that vary, e.g. '/inventory/:id'. */
  path: string;
  render: (params: Params) => ReactNode;
}

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
if (typeof window !== 'undefined') window.addEventListener('popstate', changed);

export function navigate(path: string, replace = false): void {
  history[replace ? 'replaceState' : 'pushState'](null, '', `${BASE}${path}`);
  window.scrollTo(0, 0);
  changed();
}

export function usePath(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => location.pathname.slice(BASE.length).replace(/\/+$/, '') || '/',
  );
}

export function match(pattern: string, path: string): Params | null {
  const want = pattern.split('/');
  const have = path.split('/');
  if (want.length !== have.length) return null;
  const params: Params = {};
  for (const [i, part] of want.entries()) {
    const value = have[i] ?? '';
    if (part.startsWith(':')) {
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) return null;
  }
  return params;
}

/** A real link: it can be opened in a new tab, and an ordinary click stays in the page. */
export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  return (
    <a
      {...rest}
      href={`${BASE}${to}`}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

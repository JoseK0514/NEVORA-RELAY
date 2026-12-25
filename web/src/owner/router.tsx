// Addresses for the owner screens: /owner/today, /owner/inventory/:id and so on.
import { type AnchorHTMLAttributes, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { type Params, tabAfter, tabOf } from './match.ts';

export { match, type Params } from './match.ts';

export const BASE = '/owner';
export interface OwnerRoute {
  /** Below /owner, with :names for the parts that vary, e.g. '/inventory/:id'. */
  path: string;
  render: (params: Params) => ReactNode;
}

/** What each entry of the browser's history remembers: where it was opened from, and how far down it was read. */
interface Visit {
  from?: string;
  fromTitle?: string;
  /** What the row that opened this screen called it, so its title is right before it has loaded. */
  named?: string;
  /** The tab it belongs to, where that depends on where it was opened from. */
  tab?: string | null;
  scroll?: number;
}
const visit = (): Visit => (history.state as Visit | null) ?? {};
const here = () => `${location.pathname.slice(BASE.length).replace(/\/+$/, '') || '/'}${location.search}`;
const pathOf = (address: string) => address.split('?')[0];

const tabHere = (): string | null => visit().tab ?? tabOf(pathOf(here()) ?? '/');

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    step = 'back';
    changed();
    // Back to a long list: at the row that was opened, not at the top.
    const { scroll } = visit();
    if (scroll) returnTo(scroll);
  });
}

/** Goes down to where a screen was left. A list that is still loading is waited for, unless the person moves first. */
function returnTo(scroll: number): void {
  const until = Date.now() + 5000;
  const asked = new AbortController();
  for (const own of ['pointerdown', 'wheel', 'keydown', 'popstate'] as const) window.addEventListener(own, () => asked.abort(), { signal: asked.signal, passive: true });
  const go = () => {
    if (asked.signal.aborted) return;
    const room = document.documentElement.scrollHeight - window.innerHeight;
    if (room >= scroll || Date.now() > until) {
      asked.abort();
      window.scrollTo(0, scroll);
    } else requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

/** Which way the last step went, for the small movement a screen arrives with. */
type Step = 'on' | 'back' | 'across';
let step: Step = 'across';
export const lastStep = (): Step => step;

/** How far below a tab an address is. A tab itself is 1. */
const depth = (path: string) => path.split('/').filter(Boolean).length;

export function navigate(path: string, { replace = false, named }: { replace?: boolean; named?: string } = {}): void {
  step = replace || depth(pathOf(path) ?? '') === 1 ? 'across' : 'on';
  if (replace) history.replaceState(null, '', `${BASE}${path}`);
  else {
    const from = here();
    history.replaceState({ ...visit(), scroll: window.scrollY }, '');
    history.pushState({ from, fromTitle: document.title.split(' · ')[0], named, tab: tabAfter(pathOf(path) ?? path, tabHere()) } satisfies Visit, '', `${BASE}${path}`);
  }
  window.scrollTo(0, 0);
  changed();
}

/** Goes to the screen a back button names: a real step back when that is where this one was opened from. */
export function goBack(to: string): void {
  const { from } = visit();
  if (from && pathOf(from) === pathOf(to)) history.back();
  else {
    navigate(to);
    step = 'back';
  }
}

/** Where this screen was opened from, for one that several lists open. `fallback` when it was opened by its address. */
export function useOpenedFrom(accept: (path: string) => boolean, fallback: { to: string; label: string }): { to: string; label: string } {
  // Read once: the entry this screen was opened with does not change while it is up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  return useMemo(() => {
    const { from, fromTitle } = visit();
    return from && fromTitle && accept(pathOf(from) ?? '') ? { to: from, label: fromTitle } : fallback;
  }, []);
}

/** What the row that opened this screen called it. */
export function useGivenName(): string | null {
  // Read once, as above.
  return useMemo(() => visit().named ?? null, []);
}

function useAddress<T extends string>(read: () => T): T {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, read);
}

export function usePath(): string {
  return useAddress(() => location.pathname.slice(BASE.length).replace(/\/+$/, '') || '/');
}

/** The tab to show as the current one. */
export function useTab(): string | null {
  return useAddress(() => tabHere() ?? '') || null;
}

/** The part of the address after "?", for filters: they survive going into a row and back. */
export function useQuery(): [URLSearchParams, (patch: Record<string, string>) => void] {
  const search = useAddress(() => location.search);
  const query = useMemo(() => new URLSearchParams(search), [search]);
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const text = next.toString();
    history.replaceState(history.state, '', `${location.pathname}${text ? `?${text}` : ''}`);
    changed();
  };
  return [query, set];
}

/** A real link: it can be opened in a new tab, and an ordinary click stays in the page. */
export function Link({ to, back = false, named, children, ...rest }: { to: string; back?: boolean; named?: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  return (
    <a
      {...rest}
      href={`${BASE}${to}`}
      onClick={(event) => {
        rest.onClick?.(event);
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (back) goBack(to);
        else navigate(to, { named });
      }}
    >
      {children}
    </a>
  );
}

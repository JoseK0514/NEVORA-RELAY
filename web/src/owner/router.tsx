// Addresses for the owner screens: /owner/today, /owner/inventory/:id and so on.
import { type AnchorHTMLAttributes, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { addressNow, type Params, tabAfter, tabOf } from './match.ts';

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
  /** Which entry of this visit it is, so that Back can be told from Forward. */
  at?: number;
  /** The same screen with something else chosen (`stepInto`): Back leads to it as it was. */
  within?: boolean;
}
const visit = (): Visit => (history.state as Visit | null) ?? {};
const here = () => `${location.pathname.slice(BASE.length).replace(/\/+$/, '') || '/'}${location.search}`;
const pathOf = (address: string) => address.split('?')[0];

const tabHere = (): string | null => visit().tab ?? tabOf(pathOf(here()) ?? '/');

/** The entry of the browser's history that is on screen. */
let at = 0;

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
/** An old address is put right before anything is read from it. */
const putRight = () => {
  if (!location.pathname.startsWith(`${BASE}/`)) return;
  const address = here();
  const now = addressNow(address);
  if (now !== address) history.replaceState(history.state, '', `${BASE}${now}`);
};
if (typeof window !== 'undefined') {
  putRight();
  at = visit().at ?? 0;
  // The browser would move the page being left to the place of the next one before it is turned. Here it is
  // done while turning, and what the browser did for a page that is loaded again is done here too.
  history.scrollRestoration = 'manual';
  window.addEventListener('pagehide', () => history.replaceState({ ...visit(), scroll: window.scrollY }, ''));
  if (visit().scroll) returnTo(visit().scroll ?? 0);
  window.addEventListener('popstate', (event) => {
    putRight();
    const { at: now = 0, scroll = 0 } = visit();
    const way = now > at ? 'on' : 'back';
    at = now;
    // Back to a long list: at the row that was opened, not at the top. A browser that slides the page
    // under a finger by itself has already shown the step.
    turn(way, () => goTo(scroll), !event.hasUAVisualTransition);
  });
}

/** Where a screen is read from. At once where there is room for it, so it does not come up at another place first. */
function goTo(scroll: number): void {
  if (document.documentElement.scrollHeight - window.innerHeight >= scroll) window.scrollTo(0, scroll);
  else returnTo(scroll);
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

// MARK: From one screen to the next

/** A screen whose answer is this quick comes up whole. After that its placeholder shows what is still to come. */
const HOLD_MS = 160;
/** What the screen coming up is still reading, while it is held. */
let reading: { left: number; done: () => void } | null = null;
let turned = false;
let turning: ViewTransition | null = null;

/** The last step was drawn as a whole, the screen before with the one after: neither needs a movement of its own. */
export const wasTurned = (): boolean => turned;
/** The next screen is made but not shown yet: what comes now is there from its first moment. */
export const isHeld = (): boolean => reading !== null;

/** Something the screen coming up needs is being read. Call what it returns once that is on the screen. */
export function readingNow(): () => void {
  const held = reading;
  if (!held) return () => {};
  held.left += 1;
  return () => {
    held.left -= 1;
    if (held.left === 0) held.done();
  };
}

/**
 * Puts the next screen in the place of the one before. The browser keeps a picture of the old one until
 * the new one is ready, and turns from one to the other like a page. Without that, or for someone who
 * asked for less motion, the new one fades in (wait.css).
 */
function turn(way: Step, place: () => void, drawn = true, first: () => void = () => {}): void {
  step = way;
  const root = document.documentElement;
  turned = drawn && typeof document.startViewTransition === 'function' && document.visibilityState === 'visible' && window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
  if (!turned) {
    first();
    changed();
    place();
    return;
  }
  root.dataset.turn = way;
  const mine = document.startViewTransition(async () => {
    const held = { left: 0, done: () => {} };
    const whole = new Promise<void>((done) => {
      held.done = done;
    });
    reading = held;
    flushSync(() => {
      first();
      changed();
    });
    place();
    if (held.left > 0) await Promise.race([whole, new Promise((done) => setTimeout(done, HOLD_MS))]);
    if (reading === held) reading = null;
  });
  turning = mine;
  const over = () => {
    if (turning !== mine) return;
    turning = null;
    delete root.dataset.turn;
  };
  // Another step before this one is over ends it early, which is no failure.
  mine.ready.catch(() => {});
  mine.finished.then(over, over);
}

/** How far below a tab an address is. A tab itself is 1. */
const depth = (path: string) => path.split('/').filter(Boolean).length;

interface Going {
  replace?: boolean;
  named?: string;
  /** What changes together with the screen, such as the restaurant: the one before is still shown until then. */
  first?: () => void;
}

/** From an address that only stands for another one. Where that one was opened from is where the way back leads. */
export function sendOn(path: string): void {
  history.replaceState({ ...visit(), tab: tabAfter(pathOf(path) ?? path, tabHere()), at } satisfies Visit, '', `${BASE}${path}`);
  turn('across', () => window.scrollTo(0, 0), false);
}

export function navigate(path: string, going: Going = {}): void {
  leaveFor(path, going.replace || depth(pathOf(path) ?? '') === 1 ? 'across' : 'on', going);
}

function leaveFor(address: string, way: Step, { replace = false, named, first }: Going = {}): void {
  const path = addressNow(address);
  if (replace) history.replaceState({ at } satisfies Visit, '', `${BASE}${path}`);
  else {
    const from = here();
    history.replaceState({ ...visit(), scroll: window.scrollY }, '');
    at += 1;
    history.pushState({ from, fromTitle: document.title.split(' · ')[0], named, tab: tabAfter(pathOf(path) ?? path, tabHere()), at } satisfies Visit, '', `${BASE}${path}`);
  }
  // An address that only stands for another is no step that anybody took.
  turn(way, () => window.scrollTo(0, 0), !replace, first);
}

/** Another view of the same screen, such as an earlier day: Back returns to the one before, and leaves the screen after that. */
export function stepInto(search: string): void {
  history.replaceState({ ...visit(), scroll: window.scrollY }, '');
  at += 1;
  history.pushState({ ...visit(), at, scroll: 0, within: true } satisfies Visit, '', `${location.pathname}${search}`);
  changed();
}

/** Leaves such a view by its own button. False where it was opened by its address, and nothing is behind it. */
export function stepOut(): boolean {
  if (!visit().within) return false;
  history.back();
  return true;
}

/** Goes to the screen a back button names: a real step back when that is where this one was opened from. */
export function goBack(to: string): void {
  const { from } = visit();
  if (from && pathOf(from) === pathOf(to)) history.back();
  else leaveFor(to, 'back');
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

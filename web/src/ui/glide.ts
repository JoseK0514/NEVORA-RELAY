import { type RefObject, useLayoutEffect, useRef } from 'react';

type Places = Map<string, { left: number; top: number }>;

/** Read from the layout, so neither scrolling nor a glide on its way is mistaken for a move. */
function placesIn(grid: HTMLElement | null): Places {
  const places: Places = new Map();
  for (const card of (grid?.children ?? []) as Iterable<HTMLElement>) places.set(card.dataset.testid ?? '', { left: card.offsetLeft, top: card.offsetTop });
  return places;
}

/**
 * When a ticket arrives or leaves, the others glide to their new places instead of jumping there.
 * A ticket already is in its new place while it is drawn on the way, so nothing waits for this.
 * Without motion nothing moves.
 */
export function useGlide(grid: RefObject<HTMLElement | null>, keys: string): void {
  const shown = useRef(keys);
  // Where each one is just before this change reaches the page.
  const before = shown.current === keys ? null : placesIn(grid.current);
  useLayoutEffect(() => {
    if (!before || shown.current === keys) return;
    shown.current = keys;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const now = placesIn(grid.current);
    for (const card of (grid.current?.children ?? []) as Iterable<HTMLElement>) {
      const from = before.get(card.dataset.testid ?? '');
      const to = now.get(card.dataset.testid ?? '');
      if (!from) card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      else if (to && !still && (from.left !== to.left || from.top !== to.top)) {
        card.animate([{ translate: `${from.left - to.left}px ${from.top - to.top}px` }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      }
    }
  });
}

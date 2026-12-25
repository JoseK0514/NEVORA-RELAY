// A step and the one that takes it back share a place: Hand off and its Undo, Start and Undo and Ready.
// Somebody who taps twice must not do the second by accident, so what is on the screen in such a place
// takes no tap for a moment after it changed. This says when each place changed; ui/parts.tsx waits.

/** How long a place that has just changed takes no tap. Longer than a double tap with a slow answer in between. */
export const SETTLE_AFTER_MS = 700;

/** What each place shows, and since when, by a clock that is never set back. 0: since the ticket came to the screen, so there is nothing to wait for. */
export type Places = ReadonlyMap<string, { readonly step: string; readonly since: number }>;

/** The places as they are now. The same object when nothing has changed. */
export function changed(before: Places | null, now: readonly (readonly [place: string, step: string])[], clock: number): Places {
  if (before && before.size === now.length && now.every(([place, step]) => before.get(place)?.step === step)) return before;
  return new Map(
    now.map(([place, step]) => {
      const last = before?.get(place);
      if (last?.step === step) return [place, last];
      // Food made again has a place of its own, but it stands where the other was.
      return [place, { step, since: before ? clock : 0 }];
    }),
  );
}

/** When a control for several places last changed. */
export const since = (places: Places, of: readonly string[]): number => Math.max(0, ...of.map((place) => places.get(place)?.since ?? 0));

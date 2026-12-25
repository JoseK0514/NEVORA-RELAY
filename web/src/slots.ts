// Where each ticket stands on the board. What a ticket says is always the server's latest; where it
// stands changes only at a calm moment. A ticket that left keeps its place, empty, and one that
// moved up the list stays where it was, until the hands are off the screen.
export interface Slot<T extends { id: string }> {
  item: T;
  /** No longer on the board: its place is held, with nothing in it. */
  gone: boolean;
}

/** The places for what is on the board now. With `settle` everything takes its proper place. */
export function arrange<T extends { id: string }>(before: Slot<T>[], now: T[], settle: boolean): Slot<T>[] {
  if (settle || before.every((slot) => slot.gone)) return now.map((item) => ({ item, gone: false }));
  const latest = new Map(now.map((item) => [item.id, item]));
  const held = before.map(({ item }) => {
    const fresh = latest.get(item.id);
    latest.delete(item.id);
    return { item: fresh ?? item, gone: !fresh };
  });
  // New ones go last, whatever their proper place: that moves nothing.
  return [...held, ...[...latest.values()].map((item) => ({ item, gone: false }))];
}

export function isSettled<T extends { id: string }>(slots: Slot<T>[], now: T[]): boolean {
  return slots.length === now.length && slots.every((slot, index) => !slot.gone && slot.item.id === now[index]?.id);
}

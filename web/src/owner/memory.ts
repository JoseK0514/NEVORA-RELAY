// What each screen showed last. Coming back to one shows that at once, where it was left, and the
// server's answer replaces it a moment later.
import type { OwnerModel } from './model.ts';

export interface Kept {
  data: unknown;
  at: number;
}

const remembered = new WeakMap<object, Map<string, unknown>>();
/** Every search is remembered on its own, so the oldest make room. */
const REMEMBERED_AT_MOST = 80;
/** Held with the open restaurant, so signing out or switching leaves nothing behind. */
export const memoryOf = (owner: OwnerModel): Map<string, unknown> => {
  const holder = owner.state.live ?? owner;
  const memory = remembered.get(holder) ?? new Map<string, unknown>();
  remembered.set(holder, memory);
  return memory;
};

export function remember(owner: OwnerModel, key: string, value: unknown): void {
  const memory = memoryOf(owner);
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > REMEMBERED_AT_MOST) memory.delete(memory.keys().next().value as string);
}

/** Everything that was read from this path lately, whatever was asked for with it, the newest first: what a list already said about one of its rows. */
export function alreadyKnown<T>(owner: OwnerModel, path: string): T[] {
  const start = JSON.stringify([owner.state.place?.location.id, path]).slice(0, -1);
  return [...memoryOf(owner)]
    .filter(([key]) => key.startsWith(`${start},`))
    .map(([, kept]) => (kept as Kept).data as T)
    .reverse();
}

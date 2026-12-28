/** The server keeps 60 characters. Room stays for the number. */
const ROOM = 54;

/** The name Relay gives a new kitchen screen: its station, with a number when that name is taken. */
export function nextScreenName(wanted: string, taken: readonly string[]): string {
  const base = [...wanted].slice(0, ROOM).join('').trim();
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let number = 2;
  while (used.has(`${base} ${number}`.toLowerCase())) number += 1;
  return `${base} ${number}`;
}

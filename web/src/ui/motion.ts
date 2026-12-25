/** How long after its time a movement may still be waiting before it is ended for it. */
const GRACE_MS = 400;

/**
 * Ends a movement that the browser left waiting. A movement can hold back taps, or keep a picture of
 * something that is gone on the screen, and a browser that is short of time may never start it.
 */
export function endInTime(movement: Animation, duration: number): Animation {
  const late = setTimeout(() => movement.cancel(), duration + GRACE_MS);
  const over = () => clearTimeout(late);
  movement.finished.then(over, over);
  return movement;
}

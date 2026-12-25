// When the page may move something. A change that comes from another device waits until no finger is
// on the glass and nothing was pressed, scrolled or typed for a moment, so that nothing slides
// under a finger that is on its way down.

interface Terms {
  /** How long the hands must have been still, in milliseconds. */
  quiet?: number;
  /** Not before this much time, for something that has to be seen leaving. */
  atLeast?: number;
  /** Then it goes ahead anyway, unless a finger is down. Left out: it waits as long as it takes. */
  atMost?: number;
}

/** A finger that never came up again (a lost event) stops counting after this. */
const FORGET_MS = 10_000;

/** Measured without the device's clock, which can be set back while somebody waits. */
export class Hands {
  private readonly down = new Map<number, number>();
  private last = Number.NEGATIVE_INFINITY;

  press(pointer: number): void {
    this.last = performance.now();
    this.down.set(pointer, this.last);
  }

  release(pointer: number): void {
    this.last = performance.now();
    this.down.delete(pointer);
  }

  /** Scrolling, typing, or a mouse on its way to something. */
  stir(): void {
    this.last = performance.now();
  }

  get pressed(): boolean {
    const now = performance.now();
    for (const [pointer, since] of this.down) if (now - since > FORGET_MS) this.down.delete(pointer);
    return this.down.size > 0;
  }

  /** Runs `work` at the first calm moment: at once when it is calm now. Returns a way to call it off. */
  whenCalm(work: () => void, { quiet = 700, atLeast = 0, atMost = Number.POSITIVE_INFINITY }: Terms = {}): () => void {
    const began = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const now = performance.now();
      const waited = now - began;
      const still = now - this.last;
      if (waited >= atLeast && !this.pressed && (still >= quiet || waited >= atMost)) {
        work();
        return;
      }
      timer = setTimeout(look, Math.max(50, Math.min(atLeast - waited, 250), Math.min(quiet - still, 250)));
    };
    look();
    return () => clearTimeout(timer);
  }

  /** Resolves once no finger is on the screen, so what is being pressed stays where it is. A resting hand counts for a second. */
  lifted(): Promise<void> {
    if (!this.pressed) return Promise.resolve();
    return new Promise((resolve) => {
      const enough = setTimeout(() => done(), 1000);
      const stop = this.whenCalm(() => done(), { quiet: 0 });
      const done = () => {
        clearTimeout(enough);
        stop();
        resolve();
      };
    });
  }
}

export const hands = new Hands();

if (typeof window !== 'undefined') {
  const quietly = { capture: true, passive: true } as const;
  window.addEventListener('pointerdown', (event) => hands.press(event.pointerId), quietly);
  for (const end of ['pointerup', 'pointercancel'] as const) window.addEventListener(end, (event) => hands.release(event.pointerId), quietly);
  window.addEventListener('pointermove', () => hands.stir(), quietly);
  for (const other of ['scroll', 'wheel', 'keydown'] as const) window.addEventListener(other, () => hands.stir(), quietly);
}

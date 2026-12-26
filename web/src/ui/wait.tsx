// What a screen shows while it waits, and how things on it move. The kitchen's and the owner's
// screens wait in the same way: nothing for a moment, then the shape of what is coming, then words
// when it takes long.
import { type CSSProperties, createContext, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { hands } from '../calm.ts';
import { t } from '../i18n.ts';
import type { LiveStore } from '../live.ts';
import { isSettled, arrange, type Slot } from '../slots.ts';
import { RelayMark } from './mark.tsx';
import { endInTime } from './motion.ts';
import { ActionButton, useStore } from './parts.tsx';

/** A wait this long needs more words than "Loading". */
const LONG_MS = 7000;
/** A connection that comes straight back is not worth a notice. The same on the iPad (LiveStore.swift). */
const GRACE_MS = 2000;
const GLIDE_MS = 200;

/** True once `on` has lasted for `ms`, and false again as soon as it ends. */
export function useLasting(on: boolean, ms = LONG_MS): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLasting(true), ms);
    return () => {
      clearTimeout(timer);
      setLasting(false);
    };
  }, [on, ms]);
  return on && lasting;
}

/** Down for long enough to say so. */
export function useInterrupted(live: LiveStore): boolean {
  const { connection } = useStore(live, live.getState);
  return useLasting(connection !== 'live', GRACE_MS);
}

/** One bar of a skeleton, in the line of text it stands for. */
export function Bar({ width }: { width: string }) {
  return <span className="sk" style={{ width }} />;
}

/** Around a skeleton. It is read as "Loading", and says more when it takes long. */
export function Loading({ children, className = '', label = t('Loading…') }: { children: ReactNode; className?: string; label?: string }) {
  const long = useLasting(true);
  return (
    <div className={`loading ${className}`} data-testid="loading">
      <div className="loading-words" role="status">
        {long ? <p className="slow">{t('Still loading. The connection may be slow.')}</p> : <p className="sr-only">{label}</p>}
      </div>
      {children}
    </div>
  );
}

/** While a PIN is asked for over the board, what was tapped waits for a person and not for the server. */
export const PinAsked = createContext(false);

/** Says that something being sent takes long. It lies over the screen, or over the sheet it is in. */
export function SlowNote({ on }: { on: boolean }) {
  const asking = useContext(PinAsked);
  const long = useLasting(on && !asking);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (long) ref.current?.showPopover?.();
  }, [long]);
  if (!long) return null;
  return (
    <p className="slow" popover="manual" role="status" ref={ref} data-testid="slow-note">
      {t('Still waiting for the server. The connection may be slow.')}
    </p>
  );
}

/** Before anything is open: the mark, what is happening, and what to do when it takes long. */
export function BrandWait({ title, text, slow, main = true }: { title: string; text?: string; slow: string; main?: boolean }) {
  const long = useLasting(true);
  const Title = main ? 'h1' : 'h2';
  return (
    <div className="brand-wait" role="status">
      <RelayMark />
      <Title>{title}</Title>
      <p>
        <span key={long ? 'long' : 'short'}>{long ? slow : text}</span>
      </p>
    </div>
  );
}

/** How long after it began a wait of the whole page becomes visible. */
const HOLD_BACK_MS = 200;
let wait = { began: 0, ended: Number.NEGATIVE_INFINITY };

/** The first moments of the page. One wait can pass through several of these; it is shown as one. */
export function PageWait({ title, slow }: { title: string; slow: string }) {
  const [style] = useState<CSSProperties>(() => {
    const now = performance.now();
    if (now - wait.ended > 100) wait = { began: now, ended: Number.POSITIVE_INFINITY };
    return { animationDelay: `${Math.round(HOLD_BACK_MS - (now - wait.began))}ms` };
  });
  useLayoutEffect(
    () => () => {
      wait.ended = performance.now();
    },
    [],
  );
  return (
    <main className="access access-wait" style={style}>
      <BrandWait title={title} slow={slow} />
    </main>
  );
}

/** "Try again" shows that it is trying, also when the next refusal comes at once. */
export function Retry({ again, small = false }: { again: () => Promise<unknown>; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const press = async () => {
    setBusy(true);
    await Promise.allSettled([again(), new Promise((resolve) => setTimeout(resolve, 500))]);
    if (alive.current) setBusy(false);
  };
  return <ActionButton title={t('Try again')} kind="plain" small={small} pending={busy} onClick={() => void press()} />;
}

/** The same over the whole window, for something that takes seconds and that nothing else can go on beside. */
export function WaitingRoom({ title, text, slow }: { title: string; text: string; slow: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className="waiting-room" aria-label={title} onCancel={(event) => event.preventDefault()} data-testid="waiting-room">
      <BrandWait title={title} text={text} slow={slow} main={false} />
    </dialog>
  );
}

interface Place {
  x: number;
  y: number;
  width: number;
}
const placeOf = (part: HTMLElement): Place => ({ x: part.offsetLeft, y: part.offsetTop, width: part.offsetWidth });

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * What moves cannot be pressed until it stands. The movement does not hold the taps back itself: when a
 * browser has left one waiting and it is ended, the part can stay out of reach for good.
 */
function holdTaps(part: HTMLElement, movement: Animation): void {
  gliding.set(part, movement);
  part.dataset.gliding = '';
  const stands = () => {
    if (gliding.get(part) !== movement) return;
    gliding.delete(part);
    delete part.dataset.gliding;
  };
  movement.finished.then(stands, stands);
}
const gliding = new WeakMap<HTMLElement, Animation>();

/**
 * Lets the parts of a list or a page glide to where they are now, instead of jumping there. For the
 * moment it takes, what moves cannot be pressed: a tap that was meant for what stood there before
 * reaches nothing. `moment` and `also` are what changes when the parts may have moved.
 */
export function useGlide(ref: RefObject<HTMLElement | null>, moment: unknown, also?: unknown): void {
  const places = useRef(new WeakMap<Element, Place>());
  // What opened or closed under a tap has already moved the rest: that is not to be shown again.
  useEffect(() => {
    const parent = ref.current;
    if (!parent) return;
    const sizes = new ResizeObserver(() => {
      for (const part of parent.children) if (part instanceof HTMLElement) places.current.set(part, placeOf(part));
    });
    sizes.observe(parent);
    return () => sizes.disconnect();
  }, [ref]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moment` is the reason to look again
  useLayoutEffect(() => {
    for (const part of ref.current?.children ?? []) {
      if (!(part instanceof HTMLElement)) continue;
      const now = placeOf(part);
      const before = places.current.get(part);
      places.current.set(part, now);
      // Another width is another window: nothing to follow with the eye.
      if (!before || before.width !== now.width) continue;
      const [x, y] = [before.x - now.x, before.y - now.y];
      if (x === 0 && y === 0) continue;
      const gentle = { duration: GLIDE_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
      const frames = still() ? [{ opacity: 0.2 }, {}] : [{ translate: `${x}px ${y}px` }, { translate: '0 0' }];
      holdTaps(part, endInTime(part.animate(frames, gentle), GLIDE_MS));
    }
  }, [ref, moment, also]);
}

/** Tickets in places that change only at a calm moment. See slots.ts. */
export function useSlots<T extends { id: string }>(items: T[]): Slot<T>[] {
  const [settled, setSettled] = useState<T[]>(items);
  const [slots, setSlots] = useState<Slot<T>[]>(() => arrange([], items, true));
  // Worked out while rendering, so a ticket never shows for a moment what it said before.
  if (items !== settled) {
    setSettled(items);
    setSlots(arrange(slots, items, false));
  }
  useEffect(() => {
    if (isSettled(slots, items)) return;
    // Long enough for a ticket that left to be seen leaving.
    return hands.whenCalm(() => setSlots(arrange([], items, true)), { quiet: 900, atLeast: 260 });
  }, [slots, items]);
  return slots;
}

/** Keeps the greatest height a line has had, so that what follows it never moves up. */
export function useSteadyHeight(ref: RefObject<HTMLElement | null>): void {
  const most = useRef({ width: 0, height: 0 });
  const [keep] = useState(() => () => {
    const line = ref.current;
    if (!line) return;
    line.style.minHeight = '';
    const { offsetWidth: width, offsetHeight: height } = line;
    if (most.current.width !== width) most.current = { width, height };
    most.current.height = Math.max(most.current.height, height);
    line.style.minHeight = `${most.current.height}px`;
  });
  useLayoutEffect(keep);
  // A tablet that is turned has another width, and the height for the old one means nothing there.
  useEffect(() => {
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, [keep]);
}

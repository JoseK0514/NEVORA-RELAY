// The short words that confirm an action. One place says them on each side of the product, once,
// in a live region that is there before anything is said, so that screen readers read it.
import { createContext, type CSSProperties, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActionRunner } from '../model.ts';
import { Icon, useStore } from './parts.tsx';

export interface Message {
  id: number;
  text: string;
  /** For the few moments worth a drawn check mark: a restaurant created, a shelf counted. */
  mark: boolean;
}

/** Long enough to read, and longer for more words. */
export const readingTime = (text: string): number => Math.min(9000, Math.max(4000, 2000 + text.length * 60));

const LEAVE_MS = 160;

export class Messages {
  current: Message | null = null;
  private readonly listeners = new Set<() => void>();
  private counter = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getCurrent = (): Message | null => this.current;

  private set(message: Message | null): void {
    this.current = message;
    for (const listener of this.listeners) listener();
  }

  show(text: string, mark = false): void {
    this.set({ id: ++this.counter, text, mark });
  }

  clear(): void {
    if (this.current) this.set(null);
  }
}

/** Where the messages of this part of the product are shown. The owner's side has one for all its screens. */
export const MessagesContext = createContext<Messages | null>(null);

/** Hands what a runner confirms to the one place that says it. */
export function useConfirmations(runner: ActionRunner, messages: Messages | null): void {
  const { feedback } = runner;
  useEffect(() => {
    if (feedback?.kind !== 'success' || !messages) return;
    messages.show(feedback.message, feedback.mark);
    runner.dismiss();
  }, [feedback, runner, messages]);
}

/** A check mark that draws itself once. Without motion it is simply there. */
export function DrawnCheck({ size = 22 }: { size?: number }) {
  return (
    <svg className="drawn-check" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9.5" pathLength="1" />
      <path d="M7.6 12.4l3 3 5.8-6.4" pathLength="1" />
    </svg>
  );
}

/** Buttons and fields, but not those of a sheet: it is closing, or lies over the message anyway. A row of a list is left out: it runs the whole width, and a tap goes through to it. What the connection is doing stays readable too. */
const CONTROLS = 'main :is(button:not(.o-row), input, select, textarea, .button)';
const NOTICES = '.o-notices > *';

/** How far to rise so that no button or field is covered; it stays at `now` while that is free. Where buttons leave no room, as with very large text, at least the notice below stays readable. */
function clearance(pill: HTMLElement, now: number): number {
  // In a bar it has a place of its own.
  if (getComputedStyle(pill).position !== 'fixed') return 0;
  // Where it rests, whatever its entrance is doing and however far it has risen.
  const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = pill;
  const beside = (which: string) => [...document.querySelectorAll(which)].filter((el) => !el.closest('dialog')).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.right > left && r.left < left + width);
  const notices = beside(NOTICES);
  for (const blocks of [[...beside(CONTROLS), ...notices], notices]) {
    const free = (lift: number) => !blocks.some((r) => r.bottom > top - lift - 6 && r.top < top + height - lift + 6);
    if (now > 0 && free(now)) return now;
    for (let lift = 0; lift < window.innerHeight / 2; lift += 4) if (free(lift)) return lift;
  }
  return 0;
}

/** Keeps a figure on one line with what it counts: “4.000 kg”. */
const unbroken = (text: string): string => text.replace(/(\d) (?=\p{L})/gu, '$1\u00a0');

/** Says each message for as long as it takes to read, then lets it go. It never takes a tap. */
export function Toast({ messages, rises = false }: { messages: Messages; rises?: boolean }) {
  const current = useStore(messages, messages.getCurrent);
  /** Still on screen while it fades, after the message itself is over. */
  const [shown, setShown] = useState<Message | null>(current);
  const [lift, setLift] = useState(0);
  const pill = useRef<HTMLDivElement>(null);
  if (current && current !== shown) setShown(current);

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => messages.clear(), readingTime(current.text));
    return () => clearTimeout(timer);
  }, [current, messages]);
  useEffect(() => {
    if (current || !shown) return;
    const timer = setTimeout(() => setShown(null), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [current, shown]);
  // Measured before it is painted, and again while it is up: the screen below may still be taking
  // in what the action changed.
  useLayoutEffect(() => {
    if (!rises || !current) return;
    const measure = () => {
      if (pill.current) setLift((now) => clearance(pill.current as HTMLElement, now));
    };
    setLift(pill.current ? clearance(pill.current, 0) : 0);
    const again = setInterval(measure, 200);
    return () => clearInterval(again);
  }, [current, rises]);

  return (
    <div className="toast-region" role="status" aria-live="polite" aria-atomic="true" data-testid="toast-region">
      {shown ? (
        <div ref={pill} className={`toast${current ? '' : ' toast-leaving'}`} style={lift ? ({ '--lift': `${lift}px` } as CSSProperties) : undefined} data-testid="toast">
          {/* A new element for each message: the same words said again are read again. */}
          <span className="toast-words" key={shown.id}>
            {shown.mark ? <DrawnCheck /> : <Icon name="done" />}
            <span>{unbroken(shown.text)}</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** One place for the messages of everything inside, which outlives the screens that send them. */
export function MessagesHere({ children }: { children: ReactNode }) {
  const [messages] = useState(() => new Messages());
  return (
    <MessagesContext.Provider value={messages}>
      {children}
      <Toast messages={messages} rises />
    </MessagesContext.Provider>
  );
}

export const useMessages = (): Messages | null => useContext(MessagesContext);

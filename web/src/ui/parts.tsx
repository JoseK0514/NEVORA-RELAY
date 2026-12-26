import { type ButtonHTMLAttributes, createContext, type KeyboardEvent, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowBendDownRight,
  ArrowCircleRight,
  ArrowCounterClockwise,
  ArrowLineDown,
  ArrowsClockwise,
  ArrowsLeftRight,
  ArrowUUpLeft,
  Backspace,
  BookOpen,
  CalendarDots,
  CaretDown,
  CaretRight,
  ChatText,
  Check,
  CheckCircle,
  CircleDashed,
  Clock,
  Copy,
  DeviceTablet,
  DotsThreeCircle,
  DownloadSimple,
  EnvelopeOpen,
  Export,
  FileMagnifyingGlass,
  Fire,
  FirstAidKit,
  GearSix,
  Globe,
  Hammer,
  Hash,
  Hourglass,
  type Icon as PhosphorIcon,
  type IconWeight,
  Info,
  LightningSlash,
  LinkSimple,
  ListBullets,
  ListChecks,
  ListNumbers,
  Lock,
  LockOpen,
  MagnifyingGlass,
  MapPin,
  MaskHappy,
  Minus,
  MinusCircle,
  Package,
  PaperPlaneTilt,
  Password,
  PauseCircle,
  PencilSimple,
  Play,
  PlugsConnected,
  Plus,
  Prohibit,
  PushPin,
  Question,
  Receipt,
  SealCheck,
  ShieldCheck,
  SignOut,
  SpeakerHigh,
  SpeakerNone,
  SpeakerSlash,
  SquaresFour,
  Stack,
  Storefront,
  Sun,
  Trash,
  Tray,
  TrayArrowUp,
  TreeStructure,
  User,
  UserPlus,
  UsersThree,
  Warning,
  WarningCircle,
  X,
  XCircle,
} from '@phosphor-icons/react';
import { hands } from '../calm.ts';
import { elapsed } from '../format.ts';
import { t } from '../i18n.ts';
import { defaultTargetMinutes, wait } from '../kitchen.ts';
import { SETTLE_AFTER_MS } from '../places.ts';
import { closeSheet, openSheet } from './leaving.ts';

export type Tone = 'neutral' | 'info' | 'good' | 'warning' | 'critical';

// One icon family for every screen (Phosphor, MIT). Solid shapes on buttons and badges, as the
// iPad app's symbols are; heavy strokes for the small marks that sit inside a line of text.
const ICONS = {
  check: [Check, 'bold'],
  chevron: [CaretRight, 'bold'],
  lock: [Lock, 'fill'],
  unlock: [LockOpen, 'fill'],
  dropped: [ArrowLineDown, 'bold'],
  wrong: [XCircle, 'fill'],
  clock: [Clock, 'bold'],
  alert: [Warning, 'fill'],
  alertCircle: [WarningCircle, 'fill'],
  undo: [ArrowCounterClockwise, 'bold'],
  pause: [PauseCircle, 'fill'],
  pencil: [PencilSimple, 'fill'],
  flame: [Fire, 'fill'],
  handoff: [TrayArrowUp, 'fill'],
  hourglass: [Hourglass, 'fill'],
  info: [Info, 'fill'],
  stop: [Prohibit, 'bold'],
  note: [ChatText, 'fill'],
  modifier: [ArrowBendDownRight, 'bold'],
  done: [CheckCircle, 'fill'],
  again: [ArrowsClockwise, 'bold'],
  circle: [CircleDashed, 'bold'],
  close: [X, 'bold'],
  erase: [Backspace, 'fill'],
  dots: [DotsThreeCircle, 'fill'],
  sound: [SpeakerHigh, 'fill'],
  soundless: [SpeakerNone, 'fill'],
  silent: [SpeakerSlash, 'fill'],
  // The owner's screens.
  sun: [Sun, 'fill'],
  package: [Package, 'fill'],
  gear: [GearSix, 'fill'],
  seal: [SealCheck, 'fill'],
  trash: [Trash, 'fill'],
  receipt: [Receipt, 'fill'],
  checklist: [ListChecks, 'bold'],
  grid: [SquaresFour, 'fill'],
  calendar: [CalendarDots, 'fill'],
  search: [MagnifyingGlass, 'bold'],
  book: [BookOpen, 'fill'],
  plug: [PlugsConnected, 'fill'],
  unplugged: [LightningSlash, 'fill'],
  firstAid: [FirstAidKit, 'fill'],
  person: [User, 'fill'],
  people: [UsersThree, 'fill'],
  addPerson: [UserPlus, 'fill'],
  tablet: [DeviceTablet, 'fill'],
  pin: [Password, 'fill'],
  storefront: [Storefront, 'fill'],
  records: [FileMagnifyingGlass, 'fill'],
  export: [Export, 'fill'],
  hammer: [Hammer, 'fill'],
  signOut: [SignOut, 'fill'],
  swap: [ArrowsLeftRight, 'bold'],
  plus: [Plus, 'bold'],
  minus: [Minus, 'bold'],
  belowZero: [MinusCircle, 'fill'],
  question: [Question, 'fill'],
  envelope: [EnvelopeOpen, 'fill'],
  place: [MapPin, 'fill'],
  download: [DownloadSimple, 'fill'],
  play: [Play, 'fill'],
  copy: [Copy, 'fill'],
  routing: [TreeStructure, 'fill'],
  category: [Stack, 'fill'],
  shield: [ShieldCheck, 'fill'],
  tray: [Tray, 'fill'],
  globe: [Globe, 'fill'],
  link: [LinkSimple, 'bold'],
  caret: [CaretDown, 'bold'],
  numbers: [ListNumbers, 'bold'],
  hash: [Hash, 'bold'],
  list: [ListBullets, 'bold'],
  next: [ArrowCircleRight, 'fill'],
  pushPin: [PushPin, 'fill'],
  reverse: [ArrowUUpLeft, 'bold'],
  send: [PaperPlaneTilt, 'fill'],
  mask: [MaskHappy, 'fill'],
} as const satisfies Record<string, readonly [PhosphorIcon, IconWeight]>;

export type IconName = keyof typeof ICONS;

/** Decorative: every icon sits next to the words that say the same thing. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const [Shape, weight] = ICONS[name];
  return <Shape className="icon" size={size} weight={weight} aria-hidden="true" focusable="false" />;
}

const TONE_ICON: Record<Tone, IconName> = { neutral: 'circle', info: 'info', good: 'done', warning: 'alert', critical: 'stop' };

/** A status in words, with a symbol and a colour: nothing depends on colour alone. */
export function Badge({ text, tone, icon, testId }: { text: string; tone: Tone; icon?: IconName; testId?: string }) {
  return (
    <span className={`badge tone-${tone}`} data-testid={testId}>
      <Icon name={icon ?? TONE_ICON[tone]} size={16} />
      {text}
    </span>
  );
}

interface ActionButtonProps {
  title: string;
  icon?: IconName;
  kind?: 'action' | 'ready' | 'plain' | 'danger';
  pending?: boolean;
  disabled?: boolean;
  label?: string;
  hint?: string;
  testId?: string;
  small?: boolean;
  /** When this took the place of another step. See places.ts. */
  since?: number;
  onClick: () => void;
}

/**
 * For a button in a place where another step was a moment ago. It takes no tap until that moment is
 * over and no finger is down, and a key that is held down never counts. Nothing about it looks different.
 */
export function useGuard(since = 0) {
  /** The change that has been waited out. */
  const [settled, setSettled] = useState(() => (since > 0 && performance.now() - since < SETTLE_AFTER_MS ? null : since));
  const settling = settled !== since;
  useEffect(() => {
    if (settling) return hands.whenCalm(() => setSettled(since), { quiet: 0, atLeast: SETTLE_AFTER_MS - (performance.now() - since) });
  }, [settling, since]);
  return {
    guard: {
      'data-settling': settling || undefined,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      },
    },
    /** For what reaches it without a finger: a key, or a screen reader. */
    tap: (act: () => void) => () => {
      if (!settling) act();
    },
  };
}

interface GuardedProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick' | 'onKeyDown'> {
  since: number;
  onClick: () => void;
}

/** A plain button with that guard. */
export function Guarded({ since, onClick, ...rest }: GuardedProps) {
  const { guard, tap } = useGuard(since);
  return <button type="button" {...rest} {...guard} onClick={tap(onClick)} />;
}

/** A main action. While it is being sent it says so and cannot be pressed twice. */
export function ActionButton({ title, icon, kind = 'action', pending = false, disabled = false, label, hint, testId, small = false, since, onClick }: ActionButtonProps) {
  const { guard, tap } = useGuard(since);
  return (
    <button
      type="button"
      className={`button button-${kind}${small ? ' button-small' : ''}`}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      aria-label={pending ? `${label ?? title}, ${t('Sending…')}` : label}
      title={hint}
      data-testid={testId}
      {...guard}
      onClick={tap(onClick)}
    >
      {/* The spinner lies over the icon, so the button keeps its width. */}
      {icon ? <Icon name={icon} /> : null}
      {pending ? <span className="spinner" aria-hidden="true" /> : null}
      <span>{title}</span>
    </button>
  );
}

export function useStore<T>(store: { subscribe: (listener: () => void) => () => void }, read: () => T): T {
  return useSyncExternalStore(store.subscribe, read);
}

/** The restaurant's target time for a ticket, in minutes, for everything under a kitchen board. */
export const TicketTarget = createContext(defaultTargetMinutes);

/** How far the server's clock is ahead of this device's, in milliseconds. A wait is counted by the server's. */
export const ServerClock = createContext(0);

export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** How long a ticket has waited. It stands out once it passes the restaurant's target time, and again at twice that. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow(15_000) + useContext(ServerClock);
  const target = useContext(TicketTarget);
  const { text, minutes } = elapsed(since, now);
  const late = wait(minutes, target);
  const tone: Tone = late === 'veryLate' ? 'critical' : late === 'late' ? 'warning' : 'neutral';
  let spoken = t('Waiting %@', text);
  if (tone === 'critical') spoken += `, ${t('a long wait')}`;
  if (tone === 'warning') spoken += `, ${t('getting long')}`;
  return (
    <span className={`elapsed tone-${tone}`} role="img" aria-label={spoken}>
      <Icon name={tone === 'critical' ? 'alertCircle' : 'clock'} size={16} />
      <span aria-hidden="true">{text}</span>
    </span>
  );
}

export function Banner({ text, tone, action, onAction, testId }: { text: string; tone: Tone; action?: string; onAction?: () => void; testId?: string }) {
  return (
    <div className={`banner tone-${tone}`} role={tone === 'critical' ? 'alert' : 'status'} data-testid={testId}>
      <Icon name={tone === 'critical' ? 'stop' : 'alert'} />
      <span>{text}</span>
      {action && onAction ? (
        <button type="button" className="button button-plain button-small" onClick={onAction}>
          {action}
        </button>
      ) : null}
    </div>
  );
}

/**
 * A sheet over the board. It closes by its Cancel button, by Escape, or by finishing; a stray tap
 * outside never throws away what was typed.
 */
export function Sheet({ title, onClose, children, testId, alert = false, describedBy, className }: { title: string; onClose: () => void; children: ReactNode; testId?: string; alert?: boolean; describedBy?: string; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // A layout effect: the sheet is closed while it is still in the page. Only then does the browser
  // give the keyboard and the screen reader back to the control that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) openSheet(dialog);
    return () => {
      if (dialog) closeSheet(dialog);
      // That control may be gone with what the sheet did (a removed row): go on from the screen's title.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('main h1[tabindex]')?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className ? `sheet ${className}` : 'sheet'}
      role={alert ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      data-testid={testId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        // Handled here, because a browser closes a sheet by itself at the second Escape, also while
        // it waits for an answer. A sheet over a sheet keeps the key to itself.
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClose={() => {
        // Closed by the browser all the same (a back gesture): only the screen decides that.
        if (ref.current?.isConnected && !ref.current.open) {
          ref.current.showModal();
          onClose();
        }
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}

export function EnvironmentBadge({ label }: { label: string }) {
  return (
    <span className="environment" role="img" aria-label={t('Environment: %@', label)} data-testid="environment">
      {label}
    </span>
  );
}

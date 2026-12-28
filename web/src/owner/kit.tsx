// The building blocks every owner screen shares: loading, lists, rows and forms.
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n.ts';
import { ApiError } from '../api.ts';
import { hands } from '../calm.ts';
import { ActionRunner } from '../model.ts';
import { ActionButton, Badge, Banner, Icon, type IconName, Sheet, type Tone, useStore } from '../ui/parts.tsx';
import { useConfirmations, useMessages } from '../ui/messages.tsx';
import { Retry, SlowNote, useGlide } from '../ui/wait.tsx';
import { browserZone, reasonValid, time } from './day/words.ts';
import type { OwnerModel } from './model.ts';
import { isHeld, Link, readingNow, useGivenName } from './router.tsx';
import { type Part, Skeleton } from './skeleton.tsx';

export const OwnerContext = createContext<OwnerModel | null>(null);

/** The signed-in owner: get, post, command, can, canAny, and `state.place` for the restaurant. */
export function useOwner(): OwnerModel {
  const model = useContext(OwnerContext);
  if (!model) throw new Error('useOwner is only available inside the owner screens.');
  useStore(model, model.getState);
  return model;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  /** The server refused: this person's access does not include it. Trying again would not help. */
  refused?: boolean;
  /** What is shown is from an earlier visit, and the server's answer to this one is still to come. */
  earlier: boolean;
  /** When the server last answered with what is shown, by this device's clock. */
  at: number | null;
  /** The last read did not get through, and is tried again by itself. */
  trying: boolean;
  reload: () => Promise<void>;
}

interface Held<T> {
  key: string;
  data: T | null;
  error: string | null;
  refused?: boolean;
  earlier: boolean;
  at: number | null;
  /** Reads that failed in a row, where another may work. */
  tries: number;
}

interface Kept {
  data: unknown;
  at: number;
}

/** What failed on the way, or inside the server, may work a moment later. A refusal stays one. */
const mayWorkLater = (error: unknown): boolean => error instanceof ApiError && (error.kind !== 'server' || error.status >= 500 || error.status === 429);
/** How long to wait before reading again: twice as long each time, up to the longest. */
const FIRST_PAUSE_MS = 4000;
const LONGEST_PAUSE_MS = 30_000;

/**
 * What each screen showed last. Coming back to one shows that at once, where it was left, and the
 * server's answer replaces it a moment later.
 */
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

function remember(owner: OwnerModel, key: string, value: unknown): void {
  const memory = memoryOf(owner);
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > REMEMBERED_AT_MOST) memory.delete(memory.keys().next().value as string);
}

/** Everything that was read from this path lately, whatever was asked for with it: what a list already said about one of its rows. */
export function alreadyKnown<T>(owner: OwnerModel, path: string): T[] {
  const start = JSON.stringify([owner.state.place?.location.id, path]).slice(0, -1);
  return [...memoryOf(owner)].filter(([key]) => key.startsWith(`${start},`)).map(([, kept]) => (kept as Kept).data as T);
}

const ofPerson = (path: string | null): boolean => path?.startsWith('/auth/') === true;

/**
 * Reads a path of this restaurant, or of the person's own account, again after every change. What was loaded stays up meanwhile,
 * and so does what the same screen showed on an earlier visit. A change made somewhere else is put
 * on screen when nobody is touching it. `known` is what another screen already said about it, for the
 * first moment: it has no time of its own (`at` is null) until the server has answered here.
 */
export function useLoad<T>(path: string | null, query?: Record<string, string | null | undefined>, moving?: (data: T) => boolean, known?: () => T | null): Loaded<T> {
  const owner = useOwner();
  const place = owner.state.place?.location.id;
  // What belongs to the person is theirs alone, and no restaurant's.
  const key = JSON.stringify([ofPerson(path) ? owner.state.session?.user.id : place, path, query ?? null]);
  const recall = (): Held<T> => {
    const kept = memoryOf(owner).get(key) as Kept | undefined;
    const data = (kept?.data as T | undefined) ?? known?.() ?? null;
    return { key, data, error: null, earlier: data !== null, at: kept?.at ?? null, tries: 0 };
  };
  const [held, setHeld] = useState<Held<T>>(recall);
  // Another address on the same screen (a filter, another day): what that one showed last.
  if (held.key !== key) setHeld(recall());
  const latest = useRef(0);
  const putOff = useRef<() => void>(() => {});
  const read = useCallback(
    async (gently: boolean) => {
      const [, wanted, params] = JSON.parse(key) as [string, string | null, Record<string, string> | null];
      if (wanted === null) return;
      const turn = ++latest.current;
      let next: (held: Held<T>) => Held<T>;
      let loaded = false;
      // Its first answer: a screen that is about to come up waits a moment for it.
      const shown = memoryOf(owner).has(key) ? null : readingNow();
      try {
        const data = await (ofPerson(wanted) ? owner.getMine<T>(wanted) : owner.get<T>(wanted, params ?? undefined));
        if (turn !== latest.current) return shown?.();
        const at = Date.now();
        remember(owner, key, { data, at } satisfies Kept);
        loaded = true;
        next = () => ({ key, data, error: null, earlier: false, at, tries: 0 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const refused = error instanceof ApiError && error.status === 403;
        if (turn !== latest.current) return shown?.();
        if (refused) memoryOf(owner).delete(key);
        const again = mayWorkLater(error);
        next = (h) => {
          const same = h.key === key;
          return { key, data: same && !refused ? h.data : null, error: message, refused, earlier: false, at: same ? h.at : null, tries: again ? (same ? h.tries : 0) + 1 : 0 };
        };
      }
      putOff.current();
      // Going ahead at last even under a moving hand: numbers must not stay old for long.
      putOff.current = gently && loaded ? hands.whenCalm(() => setHeld(next), { atMost: 4000 }) : (setHeld(next), () => {});
      // Once it is drawn, which React does a moment after it is told.
      if (shown) setTimeout(shown, 0);
    },
    [owner, key],
  );
  useEffect(
    () => () => {
      // Another screen or another address: an answer still on its way is for nobody.
      latest.current += 1;
      putOff.current();
    },
    [read],
  );
  const reload = useCallback(() => read(false), [read]);
  const { changes } = owner.state;
  const seen = useRef(changes);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `changes` is the reason to read again.
  useEffect(() => {
    void read(seen.current !== changes && owner.state.elsewhere);
    seen.current = changes;
  }, [read, changes]);
  // What could not be brought up to date is read again until it can, and then the notice goes by itself.
  useEffect(() => {
    if (held.key !== key || held.tries === 0 || held.data === null) return;
    const timer = setTimeout(() => void read(true), Math.min(FIRST_PAUSE_MS * 2 ** (held.tries - 1), LONGEST_PAUSE_MS));
    return () => clearTimeout(timer);
  }, [held, key, read]);
  // Work that is under way can move without the server announcing each step.
  const onItsWay = held.key === key && held.data !== null && moving?.(held.data) === true;
  useEffect(() => {
    if (!onItsWay) return;
    const timer = setInterval(() => void read(true), 4000);
    return () => clearInterval(timer);
  }, [onItsWay, read]);
  const current = held.key === key ? held : recall();
  return { data: current.data, error: current.error, refused: current.refused, earlier: current.earlier, at: current.at, trying: current.tries > 0, reload };
}

/** Holds a screen back until a second thing it shows is known too, so that thing does not push the rest down. */
export function together<T>(load: Loaded<T>, other: Loaded<unknown> | null): Loaded<T> {
  const settled = other === null || other.data !== null || other.error !== null;
  return settled || load.error ? load : { ...load, data: null };
}

/** Actions with their pending state and their result message. One per screen. */
export function useActions(): ActionRunner {
  const [runner] = useState(() => new ActionRunner());
  useStore(runner, runner.getVersion);
  return runner;
}

/** Where the notices of the connection go: beside the tabs, out of the way of what is being read. */
export const NoticePlace = createContext<HTMLElement | null>(null);

/** The title of a screen named after what it shows. Its name comes from the server, or from the row that opened it. */
function useTitle(title: string | null, kind: string | undefined): { name: string | null; spoken: string } {
  const given = useGivenName();
  const name = title ?? given;
  return { name, spoken: name ?? kind ?? t('Loading') };
}

/** One owner screen: its title, the way back, its actions, and its content once loaded. */
export function Screen<T>({ title, kind, called, back, actions, runner, load, also, waiting, known, children, testId }: {
  /** `null` while the name of what is shown is not known: then `kind` is only read aloud. */
  title: string | null;
  kind?: string;
  /** What the browser's tab and the way back from the next screen call it, where the title says too little on its own. */
  called?: string;
  back?: { to: string; label: string };
  actions?: ReactNode;
  runner?: ActionRunner;
  load?: Loaded<T>;
  /** Something else the content is made of, which can move its parts when it changes. */
  also?: unknown;
  /** The shape of the content, shown while it loads. */
  waiting?: Part[];
  /** The first part of the content, where what opened this screen already said what is in it. */
  known?: ReactNode;
  children: ReactNode | ((data: T) => ReactNode);
  testId?: string;
}) {
  const failed = load?.error != null && load.data === null;
  // A name that never came: say what kind of thing could not be shown.
  const { name, spoken } = useTitle(title ?? (failed && kind ? kind : null), kind);
  useEffect(() => {
    document.title = `${called ?? spoken} · Relay`;
  }, [called, spoken]);
  const body = typeof children === 'function' ? (load?.data != null ? children(load.data) : null) : children;
  const content = useRef<HTMLDivElement>(null);
  useGlide(content, load?.data, also);
  // How the content came: with its screen, below what was known already, or after a placeholder.
  const [first] = useState(() => (body ? 'whole' : known ? 'below' : null));
  const came = useRef<string | null>(first);
  if (body && came.current === null) came.current = isHeld() ? 'whole' : 'late';
  return (
    <div className="o-screen" data-testid={testId} data-earlier={load?.earlier || undefined}>
      <header className="o-head">
        {back ? (
          <Link to={back.to} back className="o-back" data-testid="back">
            <Icon name="chevron" size={18} />
            <span>{back.label}</span>
          </Link>
        ) : null}
        <div className="o-title">
          <h1 tabIndex={-1}>
            {name ?? (
              <>
                <span className="sr-only">{spoken}</span>
                <span className="sk sk-title" style={{ width: '6em' }} aria-hidden="true" />
              </>
            )}
          </h1>
          {actions ? <div className="o-actions">{actions}</div> : null}
        </div>
      </header>
      {load && (failed || load.refused) ? <LoadFailed load={load} /> : null}
      {load && load.data === null && !load.error ? (
        <>
          {known ? (
            <div className="o-body" data-came="whole">
              {known}
            </div>
          ) : null}
          <Skeleton parts={waiting} />
        </>
      ) : null}
      {load?.error && load.data !== null ? <NotRefreshed load={load} /> : null}
      {body ? (
        <div className="o-body" data-came={came.current} ref={content}>
          {body}
        </div>
      ) : null}
      {runner ? <Feedback runner={runner} /> : null}
      {runner ? <SlowNote on={runner.pending.size > 0} /> : null}
    </div>
  );
}

/** In place of a screen's content when there is none to show: why, and a way to try again. */
export function LoadFailed({ load }: { load: Loaded<unknown> }) {
  return (
    <div className="o-card" role="alert" data-testid={load.refused ? 'refused' : 'load-error'}>
      <Empty title={load.refused ? t('No access') : t('Couldn’t load')} icon={load.refused ? 'lock' : 'alert'}>
        <p>{load.error}</p>
        {load.refused ? null : <Retry again={load.reload} />}
      </Empty>
    </div>
  );
}

/** What is on screen stays, and the notice beside the tabs says how old it is. It goes once a read works. */
function NotRefreshed({ load }: { load: Loaded<unknown> }) {
  const place = useContext(NoticePlace);
  const zone = useOwner().state.place?.location.timezone ?? browserZone();
  if (!place) return null;
  const said = [t('Couldn’t refresh.')];
  if (load.at !== null) said.push(t('Last updated at %@.', time(new Date(load.at).toISOString(), zone)));
  if (!load.trying && load.error) said.push(load.error);
  return createPortal(
    <div className="stale">
      <Banner tone="warning" text={said.join(' ')} action={t('Try again')} onAction={() => void load.reload()} testId="load-error" />
    </div>,
    place,
  );
}

/** For a screen whose own controls stay up while a part of it loads, or cannot. */
export function LoadGate<T>({ load, waiting, children }: { load: Loaded<T>; waiting?: Part[]; children: (data: T) => ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  useGlide(content, load.data);
  if (load.data === null) return load.error ? <LoadFailed load={load} /> : <Skeleton parts={waiting} />;
  return (
    <>
      {load.error ? <NotRefreshed load={load} /> : null}
      <div className="o-body" ref={content}>
        {children(load.data)}
      </div>
    </>
  );
}

/** What came of the last action: a short word when it worked, a sheet with the reason when it was refused. */
export function Feedback({ runner }: { runner: ActionRunner }) {
  const { feedback } = runner;
  useConfirmations(runner, useMessages());
  if (feedback?.kind !== 'error') return null;
  return (
    <Sheet title={feedback.title ?? t('Couldn’t do that')} alert onClose={() => runner.dismiss()} testId="refusal">
      <p>{feedback.message}</p>
      <div className="sheet-actions">
        <ActionButton title={t('OK')} onClick={() => runner.dismiss()} />
      </div>
    </Sheet>
  );
}

/** A group of rows on one card, with an optional heading and a line of explanation below. */
export function Section({ title, footer, children, testId }: { title?: string; footer?: ReactNode; children: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section className="o-section" aria-labelledby={title ? id : undefined} data-testid={testId}>
      {title ? <h2 id={id}>{title}</h2> : null}
      <div className="o-card">{children}</div>
      {footer ? <p className="o-foot">{footer}</p> : null}
    </section>
  );
}

/** One line of a section. With `to` it opens a screen, with `onClick` it does something. */
export function Row({ title, detail, value, icon, tone = 'neutral', to, named, onClick, disabled = false, trailing, testId }: {
  title: ReactNode;
  detail?: ReactNode;
  value?: ReactNode;
  icon?: IconName;
  tone?: Tone;
  to?: string;
  /** The title of the screen it opens, when that is the name of what this row shows. */
  named?: string;
  onClick?: () => void;
  disabled?: boolean;
  trailing?: ReactNode;
  testId?: string;
}) {
  const inside = (
    <>
      {icon ? (
        <span className={`o-icon tone-${tone}`}>
          <Icon name={icon} size={20} />
        </span>
      ) : null}
      <span className="o-words">
        <span className="o-row-title">{title}</span>
        {detail ? <span className="o-row-detail">{detail}</span> : null}
      </span>
      {value !== undefined ? <span className={`o-value tone-${tone}`}>{value}</span> : null}
      {trailing}
      {to ? <Icon name="chevron" size={16} /> : null}
    </>
  );
  if (to) return <Link to={to} named={named} className="o-row o-row-link" data-testid={testId}>{inside}</Link>;
  if (onClick) return <button type="button" className="o-row o-row-link" disabled={disabled} onClick={onClick} data-testid={testId}>{inside}</button>;
  return <div className="o-row" data-testid={testId}>{inside}</div>;
}

export function Empty({ title, children, icon = 'info', testId }: { title: string; children?: ReactNode; icon?: IconName; testId?: string }) {
  return (
    <div className="o-empty" data-testid={testId}>
      <span className="empty-mark">
        <Icon name={icon} size={34} />
      </span>
      <h2>{title}</h2>
      {children ? <div>{children}</div> : null}
    </div>
  );
}

/** A labelled field. Give the control the id it receives. */
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string, describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="o-field">
      <label htmlFor={id}>{label}</label>
      {children(id, note ? `${id}-note` : undefined)}
      {note ? <p id={`${id}-note`} className={error ? 'o-note tone-critical' : 'o-note'}>{note}</p> : null}
    </div>
  );
}

/** A form in a sheet. It closes when `submit` resolves true, and by Cancel or Escape. */
export function FormSheet({ title, confirm, disabled = false, danger = false, submit, onClose, runner, children, testId }: {
  title: string;
  confirm: string;
  disabled?: boolean;
  danger?: boolean;
  submit: () => Promise<boolean>;
  onClose: () => void;
  /** Its refusals are shown inside the sheet, so what was typed is not lost. */
  runner: ActionRunner;
  children: ReactNode;
  testId?: string;
}) {
  const [busy, setBusy] = useState(false);
  const refusal = runner.feedback?.kind === 'error' ? runner.feedback : null;
  const note = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // A refusal is read where it stands, at the top, and the keyboard goes on from the button just pressed.
  useEffect(() => {
    if (!refusal || busy) return;
    note.current?.scrollIntoView({ block: 'nearest' });
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
  }, [refusal, busy]);
  // Once sent it cannot be called back, so the sheet stays until the answer is there to show.
  const close = () => {
    if (!busy) onClose();
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || disabled) return;
    runner.dismiss();
    setBusy(true);
    try {
      if (await submit()) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={title} onClose={close} testId={testId}>
      <form className="o-form" onSubmit={(event) => void send(event)}>
        {refusal ? (
          <div ref={note}>
            <Banner tone="critical" text={refusal.message} testId="form-refusal" />
          </div>
        ) : null}
        {children}
        <div className="sheet-actions">
          <button type="button" className="button button-plain" disabled={busy} onClick={close}>
            <span>{t('Cancel')}</span>
          </button>
          <button ref={button} type="submit" className={`button button-${danger ? 'danger' : 'action'}`} disabled={busy || disabled} aria-busy={busy || undefined} data-testid="sheet-confirm">
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{confirm}</span>
          </button>
        </div>
      </form>
      <SlowNote on={busy} />
    </Sheet>
  );
}

/** A link that looks like a button, for a button that opens a screen. */
export function LinkButton({ to, named, title, icon, kind = 'plain', small = false, testId }: { to: string; named?: string; title: string; icon?: IconName; kind?: 'plain' | 'action'; small?: boolean; testId?: string }) {
  return (
    <Link to={to} named={named} className={`button button-${kind}${small ? ' button-small' : ''} o-button-link`} data-testid={testId}>
      {icon ? <Icon name={icon} /> : null}
      <span>{title}</span>
    </Link>
  );
}

export function StockBadge({ status }: { status: string }) {
  if (status === 'negative') return <Badge text={t('Below zero')} tone="critical" icon="belowZero" testId="stock-status" />;
  if (status === 'low') return <Badge text={t('Low')} tone="warning" testId="stock-status" />;
  return <Badge text={t('In stock')} tone="good" testId="stock-status" />;
}

/** Why something is done: ready-made reasons to tap, or the person's own words. The server wants three characters. */
export function ReasonField({ value, onChange, label, hint, suggestions = [] }: {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  hint?: string;
  suggestions?: string[];
}) {
  return (
    <div className="o-reason">
      {suggestions.length > 0 ? (
        <div className="chips" role="group" aria-label={t('Suggested reasons')}>
          {suggestions.map((suggestion) => (
            <button type="button" key={suggestion} className="chip" aria-pressed={value === suggestion} onClick={() => onChange(suggestion)} data-testid={`reason-choice-${suggestion}`}>
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
      <Field label={label ?? t('Reason')} hint={hint ?? t('At least three characters.')}>
        {(id, describedBy) => <textarea id={id} aria-describedby={describedBy} rows={2} maxLength={300} value={value} onChange={(e) => onChange(e.target.value)} data-testid="reason-field" />}
      </Field>
    </div>
  );
}

/** Asks for the reason of a change that needs one, and confirms only once the server would accept it. */
export function ReasonSheet({ title, message, confirm, suggestions, danger = false, submit, done, onClose, testId = 'reason-sheet' }: {
  title: string;
  message: string;
  confirm: string;
  suggestions?: string[];
  danger?: boolean;
  submit: (reason: string) => Promise<unknown>;
  /** Says on the screen below what was done. */
  done?: () => void;
  onClose: () => void;
  testId?: string;
}) {
  const runner = useActions();
  const [reason, setReason] = useState('');
  const send = async () => {
    const ok = await runner.run('reasoned', () => submit(reason.trim()));
    if (ok) done?.();
    return ok;
  };
  return (
    <FormSheet title={title} confirm={confirm} danger={danger} disabled={!reasonValid(reason)} runner={runner} onClose={onClose} submit={send} testId={testId}>
      <p>{message}</p>
      <ReasonField value={reason} onChange={setReason} suggestions={suggestions} />
    </FormSheet>
  );
}

/** A question before something that is not easily taken back. A refusal is said in the sheet, where it was asked. */
export function ConfirmSheet({ title, message, confirm, cancel, danger = true, instead = null, act, done, onClose }: {
  title: string;
  message?: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  /** Once refused, the way on: it takes the place of the button that would only be refused again. */
  instead?: { title: string; go: () => void; testId: string } | null;
  act: () => unknown;
  done?: () => void;
  onClose: () => void;
}) {
  const runner = useActions();
  const words = useId();
  const refusal = runner.feedback?.kind === 'error' ? runner.feedback.message : null;
  const busy = runner.isPending('confirm');
  const close = () => {
    if (!busy) onClose();
  };
  const go = async () => {
    if (!(await runner.run('confirm', async () => await act()))) return;
    done?.();
    onClose();
  };
  return (
    <Sheet title={title} alert onClose={close} testId="confirm" describedBy={message ? words : undefined}>
      {refusal ? <Banner tone="critical" text={refusal} testId="form-refusal" /> : null}
      {message ? <p id={words}>{message}</p> : null}
      <div className="sheet-actions">
        <ActionButton title={cancel ?? t('Cancel')} kind="plain" disabled={busy} onClick={close} />
        {instead && !busy ? (
          <ActionButton title={instead.title} onClick={instead.go} testId={instead.testId} />
        ) : (
          <ActionButton title={confirm} kind={danger ? 'danger' : 'action'} pending={busy} onClick={() => void go()} testId="confirm-yes" />
        )}
      </div>
      <SlowNote on={runner.isPending('confirm')} />
    </Sheet>
  );
}

// The building blocks every owner screen shares: loading, lists, rows and forms.
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { ActionRunner } from '../model.ts';
import { ActionButton, Badge, Banner, Icon, type IconName, Sheet, type Tone, useStore } from '../ui/parts.tsx';
import { useConfirmations, useMessages } from '../ui/messages.tsx';
import { reasonValid } from './day/words.ts';
import type { OwnerModel } from './model.ts';
import { Link } from './router.tsx';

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
  reload: () => Promise<void>;
}

interface Held<T> {
  key: string;
  data: T | null;
  error: string | null;
  refused?: boolean;
}

/** What long lists showed last, so going back to one finds the same rows where they were. */
const remembered = new WeakMap<object, Map<string, unknown>>();
/** Held with the open restaurant, so signing out or switching leaves nothing behind. */
export const memoryOf = (owner: OwnerModel): Map<string, unknown> => {
  const holder = owner.state.live ?? owner;
  const memory = remembered.get(holder) ?? new Map<string, unknown>();
  remembered.set(holder, memory);
  return memory;
};

/**
 * Reads a path of this restaurant, again after every change. What was loaded stays up meanwhile.
 * `keep` is for lists that open details: the list is shown at once when coming back, then refreshed.
 */
export function useLoad<T>(path: string | null, query?: Record<string, string | null | undefined>, { keep = false }: { keep?: boolean } = {}): Loaded<T> {
  const owner = useOwner();
  const place = owner.state.place?.location.id;
  const key = JSON.stringify([place, path, query ?? null]);
  const [held, setHeld] = useState<Held<T>>(() => ({ key, data: keep ? ((memoryOf(owner).get(key) as T | undefined) ?? null) : null, error: null }));
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const [, wanted, params] = JSON.parse(key) as [string, string | null, Record<string, string> | null];
    if (wanted === null) return;
    const turn = ++latest.current;
    try {
      const data = await owner.get<T>(wanted, params ?? undefined);
      if (keep) memoryOf(owner).set(key, data);
      if (turn === latest.current) setHeld({ key, data, error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const refused = error instanceof ApiError && error.status === 403;
      if (turn === latest.current) setHeld((h) => ({ key, data: h.key === key && !refused ? h.data : null, error: message, refused }));
    }
  }, [owner, key, keep]);
  const changes = owner.state.changes;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `changes` is the reason to read again.
  useEffect(() => void reload(), [reload, changes]);
  const current = held.key === key;
  return { data: current ? held.data : null, error: current ? held.error : null, refused: current ? held.refused : false, reload };
}

/** Actions with their pending state and their result message. One per screen. */
export function useActions(): ActionRunner {
  const [runner] = useState(() => new ActionRunner());
  useStore(runner, runner.getVersion);
  return runner;
}

/** One owner screen: its title, the way back, its actions, and its content once loaded. */
export function Screen<T>({ title, back, actions, runner, load, children, testId }: {
  title: string;
  back?: { to: string; label: string };
  actions?: ReactNode;
  runner?: ActionRunner;
  load?: Loaded<T>;
  children: ReactNode | ((data: T) => ReactNode);
  testId?: string;
}) {
  useEffect(() => {
    document.title = `${title} · Relay`;
  }, [title]);
  const body = typeof children === 'function' ? (load?.data != null ? children(load.data) : null) : children;
  return (
    <div className="o-screen" data-testid={testId}>
      <header className="o-head">
        {back ? (
          <Link to={back.to} back className="o-back" data-testid="back">
            <Icon name="chevron" size={18} />
            <span>{back.label}</span>
          </Link>
        ) : null}
        <div className="o-title">
          <h1 tabIndex={-1}>{title}</h1>
          {actions ? <div className="o-actions">{actions}</div> : null}
        </div>
      </header>
      {load?.error && load.refused ? (
        <div className="o-card" data-testid="refused">
          <Empty title="No access" icon="lock">
            {load.error}
          </Empty>
        </div>
      ) : load?.error ? (
        <Banner tone="critical" text={load.error} action="Try again" onAction={() => void load.reload()} testId="load-error" />
      ) : null}
      {load && load.data === null && !load.error ? (
        <p className="quiet o-loading" role="status">
          <span className="spinner" aria-hidden="true" /> Loading…
        </p>
      ) : null}
      {body}
      {runner ? <Feedback runner={runner} /> : null}
    </div>
  );
}

/** What came of the last action: a short word when it worked, a sheet with the reason when it was refused. */
export function Feedback({ runner }: { runner: ActionRunner }) {
  const { feedback } = runner;
  useConfirmations(runner, useMessages());
  if (feedback?.kind !== 'error') return null;
  return (
    <Sheet title={feedback.title ?? 'Couldn’t do that'} alert onClose={() => runner.dismiss()} testId="refusal">
      <p>{feedback.message}</p>
      <div className="sheet-actions">
        <ActionButton title="OK" onClick={() => runner.dismiss()} />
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
export function Row({ title, detail, value, icon, tone = 'neutral', to, onClick, disabled = false, trailing, testId }: {
  title: ReactNode;
  detail?: ReactNode;
  value?: ReactNode;
  icon?: IconName;
  tone?: Tone;
  to?: string;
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
  if (to) return <Link to={to} className="o-row o-row-link" data-testid={testId}>{inside}</Link>;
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
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string, describedBy: string | undefined) => ReactNode }) {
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
            <span>Cancel</span>
          </button>
          <button ref={button} type="submit" className={`button button-${danger ? 'danger' : 'action'}`} disabled={busy || disabled} aria-busy={busy || undefined} data-testid="sheet-confirm">
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{confirm}</span>
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** A link that looks like a button, for a button that opens a screen. */
export function LinkButton({ to, title, icon, small = false, testId }: { to: string; title: string; icon?: IconName; small?: boolean; testId?: string }) {
  return (
    <Link to={to} className={`button button-plain${small ? ' button-small' : ''} o-button-link`} data-testid={testId}>
      {icon ? <Icon name={icon} /> : null}
      <span>{title}</span>
    </Link>
  );
}

export function StockBadge({ status }: { status: string }) {
  if (status === 'negative') return <Badge text="Below zero" tone="critical" icon="belowZero" testId="stock-status" />;
  if (status === 'low') return <Badge text="Low" tone="warning" testId="stock-status" />;
  return <Badge text="In stock" tone="good" testId="stock-status" />;
}

/** Why something is done: ready-made reasons to tap, or the person's own words. The server wants three characters. */
export function ReasonField({ value, onChange, label = 'Reason', hint = 'At least three characters. The reason is kept in the history.', suggestions = [] }: {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  hint?: string;
  suggestions?: string[];
}) {
  return (
    <div className="o-reason">
      {suggestions.length > 0 ? (
        <div className="chips" role="group" aria-label="Suggested reasons">
          {suggestions.map((suggestion) => (
            <button type="button" key={suggestion} className="chip" aria-pressed={value === suggestion} onClick={() => onChange(suggestion)} data-testid={`reason-choice-${suggestion}`}>
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
      <Field label={label} hint={hint}>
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
export function ConfirmSheet({ title, message, confirm, cancel = 'Cancel', danger = true, act, done, onClose }: {
  title: string;
  message?: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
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
        <ActionButton title={cancel} kind="plain" disabled={busy} onClick={close} />
        <ActionButton title={confirm} kind={danger ? 'danger' : 'action'} pending={busy} onClick={() => void go()} testId="confirm-yes" />
      </div>
    </Sheet>
  );
}

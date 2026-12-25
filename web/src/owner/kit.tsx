// The building blocks every owner screen shares: loading, lists, rows and forms.
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../api.ts';
import { ActionRunner } from '../model.ts';
import { ActionButton, Banner, Icon, type IconName, Sheet, type Tone, useStore } from '../ui/parts.tsx';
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
  const feedback = runner?.feedback;
  useEffect(() => {
    if (feedback?.kind !== 'success') return;
    const timer = setTimeout(() => runner?.dismiss(), 4000);
    return () => clearTimeout(timer);
  }, [feedback, runner]);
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
      {feedback?.kind === 'success' ? (
        <div className="toast" role="status" data-testid="toast">
          <Icon name="done" /> <span>{feedback.message}</span>
        </div>
      ) : null}
      {feedback?.kind === 'error' ? (
        <Sheet title={feedback.title ?? 'Couldn’t do that'} alert onClose={() => runner?.dismiss()} testId="refusal">
          <p>{feedback.message}</p>
          <div className="sheet-actions">
            <ActionButton title="OK" onClick={() => runner?.dismiss()} />
          </div>
        </Sheet>
      ) : null}
    </div>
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
    <Sheet title={title} onClose={onClose} testId={testId}>
      <form className="o-form" onSubmit={(event) => void send(event)}>
        {refusal ? <Banner tone="critical" text={refusal.message} testId="form-refusal" /> : null}
        {children}
        <div className="sheet-actions">
          <button type="button" className="button button-plain" onClick={onClose}>
            <span>Cancel</span>
          </button>
          <button type="submit" className={`button button-${danger ? 'danger' : 'action'}`} disabled={busy || disabled} aria-busy={busy || undefined} data-testid="sheet-confirm">
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{confirm}</span>
          </button>
        </div>
      </form>
    </Sheet>
  );
}

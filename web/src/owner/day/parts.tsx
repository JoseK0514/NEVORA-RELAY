// Pieces shared by the owner's day, people and records screens.
import { type ReactNode, useEffect, useState } from 'react';
import { ActionButton, Badge, Icon, type IconName, Sheet, type Tone } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, type Loaded, useActions, useOwner } from '../kit.tsx';
import { humanize, reasonValid, zoneName, zonesMatching } from './words.ts';

/** The time zone of the restaurant being looked at. Every time on screen is the kitchen's own. */
export function useZone(): string {
  return useOwner().state.place?.location.timezone ?? 'UTC';
}

/** A fact and its value: read together, side by side where they fit. */
export function Fact({ label, value, tone = 'neutral', testId }: { label: string; value: ReactNode; tone?: Tone; testId?: string }) {
  return (
    <dl className="d-fact" data-testid={testId}>
      <dt>{label}</dt>
      <dd className={`tone-${tone}`}>{value}</dd>
    </dl>
  );
}

/** Words of their own on a card: a state and what it means. */
export function Note({ icon, tone = 'neutral', title, children }: { icon?: IconName; tone?: Tone; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-row">
      {icon ? (
        <span className={`o-icon tone-${tone}`}>
          <Icon name={icon} size={20} />
        </span>
      ) : null}
      <span className="o-words">
        {title ? <span className="o-row-title">{title}</span> : null}
        {children ? <span className="o-row-detail">{children}</span> : null}
      </span>
    </div>
  );
}

/** A section that has nothing in it yet. */
export function EmptyCard({ title, icon, children, testId }: { title: string; icon: IconName; children?: ReactNode; testId?: string }) {
  return (
    <div className="o-card">
      <Empty title={title} icon={icon} testId={testId}>
        {children}
      </Empty>
    </div>
  );
}

/** A second thing a screen loads, on its own: its failure is said where it would have been. */
export function LoadNote({ load }: { load: Loaded<unknown> }) {
  if (load.error) {
    return (
      <div className="d-inset">
        <p className="error">{load.error}</p>
        <ActionButton title="Try again" kind="plain" small onClick={() => void load.reload()} />
      </div>
    );
  }
  return (
    <p className="quiet d-inset" role="status">
      <span className="spinner" aria-hidden="true" /> Loading…
    </p>
  );
}

export function KitchenStateBadge({ state }: { state: string }) {
  switch (state) {
    case 'held':
      return <Badge text="Held" tone="neutral" icon="pause" />;
    case 'active':
      return <Badge text="In the kitchen" tone="warning" icon="flame" />;
    case 'ready':
      return <Badge text="Ready" tone="good" />;
    case 'handed_off':
      return <Badge text="Handed off" tone="info" icon="seal" />;
    case 'canceled':
      return <Badge text="Canceled" tone="critical" icon="wrong" />;
    default:
      return <Badge text={humanize(state)} tone="neutral" />;
  }
}

export function IntegrationBadge({ status }: { status: string }) {
  switch (status) {
    case 'verified':
      return <Badge text="Verified" tone="good" />;
    case 'mapped':
      return <Badge text="Mapped · not verified" tone="info" icon="link" />;
    case 'connected':
      return <Badge text="Connected · not mapped" tone="info" icon="link" />;
    case 'degraded':
      return <Badge text="Degraded" tone="warning" />;
    case 'disconnected':
      return <Badge text="Disconnected" tone="critical" icon="unplugged" />;
    default:
      return <Badge text={humanize(status)} tone="neutral" />;
  }
}

export function StockBadge({ status }: { status: string }) {
  if (status === 'negative') return <Badge text="Below zero" tone="critical" icon="belowZero" />;
  if (status === 'low') return <Badge text="Low" tone="warning" />;
  return <Badge text="In stock" tone="good" />;
}

/** Why something is done. The server wants three characters and keeps them with the history. */
export function ReasonField({ value, onChange, label = 'Reason', hint = 'At least three characters. The reason is kept in the history.', suggestions = [] }: {
  value: string;
  onChange: (next: string) => void;
  label?: string;
  hint?: string;
  suggestions?: string[];
}) {
  return (
    <>
      {suggestions.length > 0 ? (
        <div className="chips">
          {suggestions.map((suggestion) => (
            <button type="button" key={suggestion} className="chip" aria-pressed={value === suggestion} onClick={() => onChange(suggestion)}>
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}
      <Field label={label} hint={hint}>
        {(id, describedBy) => <textarea id={id} aria-describedby={describedBy} rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} data-testid="reason-field" />}
      </Field>
    </>
  );
}

/** Asks for the reason of a change that needs one, and confirms only once the server would accept it. */
export function ReasonSheet({ title, message, confirm, suggestions, danger = false, submit, onClose, testId }: {
  title: string;
  message: string;
  confirm: string;
  suggestions?: string[];
  danger?: boolean;
  submit: (reason: string) => Promise<unknown>;
  onClose: () => void;
  testId?: string;
}) {
  const runner = useActions();
  const [reason, setReason] = useState('');
  return (
    <FormSheet title={title} confirm={confirm} danger={danger} disabled={!reasonValid(reason)} runner={runner} onClose={onClose} submit={() => runner.run('reasoned', () => submit(reason.trim()))} testId={testId}>
      <p>{message}</p>
      <ReasonField value={reason} onChange={setReason} suggestions={suggestions} />
    </FormSheet>
  );
}

/** A question before something that is not easily taken back. */
export function ConfirmSheet({ title, message, confirm, danger = true, cancel = 'Cancel', act, onClose }: {
  title: string;
  message?: string;
  confirm: string;
  danger?: boolean;
  cancel?: string;
  act: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={title} alert onClose={onClose} testId="confirm">
      {message ? <p>{message}</p> : null}
      <div className="sheet-actions">
        <ActionButton title={cancel} kind="plain" onClick={onClose} />
        <ActionButton
          title={confirm}
          kind={danger ? 'danger' : 'action'}
          testId="confirm-yes"
          onClick={() => {
            onClose();
            act();
          }}
        />
      </div>
    </Sheet>
  );
}

export interface OneTimeCode {
  title: string;
  explanation: string;
  code: string;
}

/** A pairing or invitation code the server will not show again, so only Done closes it. */
export function OneTimeCodeSheet({ title, explanation, code, onDone }: OneTimeCode & { onDone: () => void }) {
  const [copied, setCopied] = useState<'copied' | 'refused' | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 4000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied('copied');
    } catch {
      setCopied('refused');
    }
  };
  return (
    <Sheet title={title} onClose={() => {}} testId="code-sheet">
      <p className="quiet">{explanation}</p>
      <p className="d-code">
        <span aria-hidden="true" data-testid="one-time-code">
          {code}
        </span>
        <span className="sr-only">Code {[...code].join(' ')}</span>
      </p>
      <p className="quiet small">This code is shown once. It can’t be recovered after you close this screen.</p>
      <div className="sheet-actions">
        <ActionButton title={copied === 'copied' ? 'Copied' : 'Copy code'} icon={copied === 'copied' ? 'check' : 'copy'} kind="plain" onClick={() => void copy()} testId="code-copy" />
        <ActionButton title="Done" onClick={onDone} testId="code-done" />
      </div>
      <p className="sr-only" role="status">
        {copied === 'copied' ? 'Code copied' : ''}
      </p>
      {copied === 'refused' ? <p className="error">The browser didn’t allow copying. Select the code and copy it.</p> : null}
    </Sheet>
  );
}

const ZONES: string[] = (() => {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return known.includes('UTC') ? known : [...known, 'UTC'];
})();

/** The time zone, chosen from a list that can be searched: there are several hundred. */
export function ZoneField({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const zones = ZONES.includes(value) || !value ? ZONES : [value, ...ZONES];
  const found = zonesMatching(zones, search);
  const close = () => {
    setOpen(false);
    setSearch('');
  };
  return (
    <>
      <Field label="Time zone">
        {(id) => (
          <button type="button" id={id} className="d-picker" aria-haspopup="dialog" aria-label={`Time zone, ${zoneName(value)}`} onClick={() => setOpen(true)} data-testid="zone">
            <span>{zoneName(value)}</span>
            <Icon name="chevron" size={16} />
          </button>
        )}
      </Field>
      {open ? (
        <Sheet title="Time zone" onClose={close} testId="zone-sheet">
          <Field label="Search">
            {(id) => <input id={id} type="search" autoComplete="off" placeholder="City or region" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="zone-search" />}
          </Field>
          {found.length === 0 ? <p className="quiet">No time zone matches.</p> : null}
          <ul className="d-zones">
            {found.map((zone) => (
              <li key={zone}>
                <button
                  type="button"
                  className="o-row o-row-link"
                  aria-pressed={zone === value}
                  onClick={() => {
                    onChange(zone);
                    close();
                  }}
                >
                  <span className="o-words">{zoneName(zone)}</span>
                  {zone === value ? (
                    <span className="tone-info">
                      <Icon name="check" size={18} />
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
          <div className="sheet-actions">
            <ActionButton title="Cancel" kind="plain" onClick={close} />
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

/** One of a few choices, all visible. */
export function Choices({ legend, titled = false, options, value, onChange, testId }: {
  legend: string;
  /** The heading above already says it: the legend is only read aloud. */
  titled?: boolean;
  options: readonly (readonly [string, string])[];
  value: string;
  onChange: (next: string) => void;
  testId?: string;
}) {
  const name = `choice-${legend.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <fieldset className="choices" data-testid={testId}>
      <legend className={titled ? 'sr-only' : undefined}>{legend}</legend>
      {options.map(([key, label]) => (
        <label key={key} className="choice">
          <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Any number of a list, each on or off. */
export function Checks({ legend, options, value, onChange, testId }: {
  legend: string;
  options: readonly (readonly [string, string, boolean?])[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  testId?: string;
}) {
  return (
    <fieldset className="choices" data-testid={testId}>
      <legend>{legend}</legend>
      {options.map(([key, label, off]) => (
        <label key={key} className="choice">
          <input type="checkbox" value={key} disabled={off} checked={value.includes(key)} onChange={(e) => onChange(e.target.checked ? [...value, key] : value.filter((v) => v !== key))} />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}


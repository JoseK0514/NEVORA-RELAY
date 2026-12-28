// Pieces shared by the owner's day, people and records screens.
import { type ReactNode, useEffect, useId, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Icon, type IconName, Sheet, type Tone } from '../../ui/parts.tsx';
import { Empty, Field, type Loaded, useOwner } from '../kit.tsx';
import { alreadyKnown } from '../memory.ts';
import type { InventoryList } from '../stock/types.ts';
import { Retry } from '../../ui/wait.tsx';
import { SkeletonRows } from '../skeleton.tsx';
import type { UnitOf } from './problems.ts';
import { humanize, zoneName, zonesMatching } from './words.ts';

/** The time zone of the restaurant being looked at. Every time on screen is the kitchen's own. */
export function useZone(): string {
  return useOwner().state.place?.location.timezone ?? 'UTC';
}

/** The unit of an ingredient, where a list of the stock was read on this visit. */
export function useUnits(): UnitOf {
  const owner = useOwner();
  return (name) =>
    alreadyKnown<InventoryList>(owner, '/inventory')
      .flatMap((list) => list.ingredients)
      .find((one) => one.name === name)?.baseUnit;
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

/** A row that opens to show what is under it: what most people never need, one tap away. */
export function Fold({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="o-row o-row-link d-fold" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} data-testid={testId}>
        <span className="o-words">
          <span className="o-row-title">{title}</span>
        </span>
        <Icon name="chevron" size={16} />
      </button>
      {open ? (
        <div id={id} className="d-folded">
          {children}
        </div>
      ) : null}
    </>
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
        <Retry again={load.reload} small />
      </div>
    );
  }
  return <SkeletonRows rows={2} />;
}

export function KitchenStateBadge({ state }: { state: string }) {
  switch (state) {
    case 'held':
      return <Badge text={t('Held')} tone="neutral" icon="pause" />;
    case 'active':
      return <Badge text={t('In the kitchen')} tone="warning" icon="flame" />;
    case 'ready':
      return <Badge text={t('Ready')} tone="good" />;
    case 'handed_off':
      return <Badge text={t('Handed off')} tone="info" icon="seal" />;
    case 'canceled':
      return <Badge text={t('Canceled')} tone="critical" icon="wrong" />;
    default:
      return <Badge text={humanize(state)} tone="neutral" />;
  }
}

export function IntegrationBadge({ status }: { status: string }) {
  switch (status) {
    case 'verified':
      return <Badge text={t('Working')} tone="good" />;
    case 'mapped':
      return <Badge text={t('Waiting for the first order')} tone="info" icon="link" />;
    case 'connected':
      return <Badge text={t('Choose its location')} tone="info" icon="link" />;
    case 'degraded':
      return <Badge text={t('Having problems')} tone="warning" />;
    case 'disconnected':
      return <Badge text={t('Disconnected')} tone="critical" icon="unplugged" />;
    default:
      return <Badge text={humanize(status)} tone="neutral" />;
  }
}

export interface OneTimeCode {
  title: string;
  explanation: string;
  code: string;
}

/** A code of four groups in two parts; a shorter one stays whole. */
function halves(code: string): string[] {
  const groups = code.split('-');
  return groups.length < 4 ? [code] : [`${groups.slice(0, 2).join('-')}-`, groups.slice(2).join('-')];
}

/** A code the server will not show again, and copying it. `also` goes beside the button that copies. */
export function CodeToKeep({ code, note, also }: { code: string; note?: string; also?: ReactNode }) {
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
    <>
      <p className="d-code">
        <span aria-hidden="true" data-secret="" data-testid="one-time-code">
          {/* A long code breaks in the middle, not after whatever fits. */}
          {halves(code).map((half) => (
            <span key={half} className="d-half">
              {half}
            </span>
          ))}
        </span>
        <span className="sr-only" data-secret="">
          {t('Code %@', [...code].join(' '))}
        </span>
      </p>
      {note ? <p className="quiet small">{note}</p> : null}
      <div className="sheet-actions">
        <ActionButton title={copied === 'copied' ? t('Copied') : t('Copy')} icon={copied === 'copied' ? 'check' : 'copy'} kind="plain" onClick={() => void copy()} testId="code-copy" />
        {also}
      </div>
      <p className="sr-only" role="status">
        {copied === 'copied' ? t('Code copied') : ''}
      </p>
      {copied === 'refused' ? <p className="error" role="alert">{t('The browser didn’t allow copying. Select the code and copy it.')}</p> : null}
    </>
  );
}

/** A pairing or invitation code the server will not show again, so only Done closes it. */
export function OneTimeCodeSheet({ title, explanation, code, done = t('Done'), onDone }: OneTimeCode & { done?: string; onDone: () => void }) {
  return (
    <Sheet title={title} onClose={() => {}} testId="code-sheet">
      <p className="quiet">{explanation}</p>
      <CodeToKeep code={code} note={t('You can’t see this code again after you close it.')} also={<ActionButton title={done} onClick={onDone} testId="code-done" />} />
    </Sheet>
  );
}

const ZONES: string[] = (() => {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return known.includes('UTC') ? known : [...known, 'UTC'];
})();

/** A long list to choose one from, found by typing a part of its name. */
export function SearchSheet({ title, placeholder, nothing, options, matching, value, onPick, onClose, testId }: {
  title: string;
  placeholder: string;
  /** Said when nothing matches. */
  nothing: string;
  options: readonly { value: string; label: string }[];
  /** The ones a search finds. */
  matching: (search: string) => readonly { value: string; label: string }[];
  value: string;
  onPick: (value: string) => void;
  onClose: () => void;
  testId: string;
}) {
  const [search, setSearch] = useState('');
  const found = search.trim() ? matching(search) : options;
  return (
    <Sheet title={title} onClose={onClose} testId={`${testId}-sheet`}>
      {/* Return only searches here: it must not send the form this field belongs to. */}
      <Field label={t('Search')}>
        {(id) => <input id={id} type="search" autoComplete="off" placeholder={placeholder} value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} data-testid={`${testId}-search`} />}
      </Field>
      <p className={found.length === 0 ? 'quiet' : 'sr-only'} role="status">
        {found.length === 0 ? nothing : search.trim() ? t('%lld found', found.length) : ''}
      </p>
      <ul className="d-zones">
        {found.map((option) => (
          <li key={option.value}>
            <button
              type="button"
              className="o-row o-row-link"
              aria-pressed={option.value === value}
              onClick={() => {
                onPick(option.value);
                onClose();
              }}
            >
              <span className="o-words">{option.label}</span>
              {option.value === value ? (
                <span className="tone-info">
                  <Icon name="check" size={18} />
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      <div className="sheet-actions">
        <ActionButton title={t('Cancel')} kind="plain" onClick={onClose} />
      </div>
    </Sheet>
  );
}

const zoneOption = (zone: string) => ({ value: zone, label: zoneName(zone) });

/** The time zone, chosen from a list that can be searched: there are several hundred. */
export function ZoneField({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const [open, setOpen] = useState(false);
  const zones = ZONES.includes(value) || !value ? ZONES : [value, ...ZONES];
  return (
    <>
      <Field label={t('Time zone')}>
        {(id) => (
          <button type="button" id={id} className="d-picker" aria-haspopup="dialog" aria-label={t('Time zone, %@', zoneName(value))} onClick={() => setOpen(true)} data-testid="zone">
            <span>{zoneName(value)}</span>
            <Icon name="chevron" size={16} />
          </button>
        )}
      </Field>
      {open ? (
        <SearchSheet title={t('Time zone')} placeholder={t('City or region')} nothing={t('No time zone matches.')} options={zones.map(zoneOption)} matching={(search) => zonesMatching(zones, search).map(zoneOption)} value={value} onPick={onChange} onClose={() => setOpen(false)} testId="zone" />
      ) : null}
    </>
  );
}

/** One of a few choices, all visible. */
export function Choices({ legend, titled = false, options, value, onChange, testId }: {
  legend: string;
  /** The heading above already says it: the legend is only read aloud. */
  titled?: boolean;
  /** The value, its name and, where the name does not say it all, what it means. */
  options: readonly (readonly [string, string, string?])[];
  value: string;
  onChange: (next: string) => void;
  testId?: string;
}) {
  const name = `choice-${legend.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <fieldset className="choices" data-testid={testId}>
      <legend className={titled ? 'sr-only' : undefined}>{legend}</legend>
      {options.map(([key, label, meaning]) => (
        <label key={key} className={meaning ? 'choice d-choice' : 'choice'}>
          <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} />
          {meaning ? (
            <span className="o-words">
              <span className="o-row-title">{label}</span>
              <span className="o-row-detail">{meaning}</span>
            </span>
          ) : (
            <span>{label}</span>
          )}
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


/**
 * The end of a form that is a screen of its own: Save, and beside it what became of it. The words have
 * their room before they are there, so nothing moves when they come or go.
 */
export function SaveRow({ pending, disabled, testId, children }: { pending: boolean; disabled: boolean; testId: string; children: ReactNode }) {
  return (
    <div className="d-save">
      <button type="submit" className="button button-action" disabled={disabled || pending} aria-busy={pending || undefined} data-testid={testId}>
        {pending ? <span className="spinner" aria-hidden="true" /> : null}
        <span>{t('Save')}</span>
      </button>
      <p role="status">{children}</p>
    </div>
  );
}

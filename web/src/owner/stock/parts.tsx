// Small pieces the stock and setup screens share, on top of the owner kit.
import { type ReactNode, useEffect, useId, useState } from 'react';
import { t } from '../../i18n.ts';
import { Icon, type IconName, type Tone } from '../../ui/parts.tsx';
import { SearchSheet } from '../day/parts.tsx';
import { Field } from '../kit.tsx';
import { amount, parseInput, unitLabel } from '../quantity.ts';
import { useQuery } from '../router.tsx';
import type { Station } from './types.ts';
import { LONG_LIST, namesMatching, notANumber } from './words.ts';

/** A quantity whose unit steps back, so columns of numbers can be compared. */
export function Amount({ text, unit }: { text: string; unit: string }) {
  return (
    <>
      <span className="s-number">{amount(text)}</span> <span className="s-unit">{unitLabel(unit)}</span>
    </>
  );
}

/** A line of words with a symbol, for a remark inside a card. */
export function Remark({ icon, tone = 'neutral', children, testId }: { icon: IconName; tone?: Tone; children: ReactNode; testId?: string }) {
  return (
    <p className={`s-remark tone-${tone}`} data-testid={testId}>
      <Icon name={icon} size={18} />
      <span>{children}</span>
    </p>
  );
}

/** A native select drawn like the other fields. */
export function Select({ id, value, onChange, options, label, describedBy, disabled = false, testId }: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  /** For a select without a visible label of its own. */
  label?: string;
  describedBy?: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <span className="s-select">
      <span aria-hidden="true">{options.find((o) => o.value === value)?.label}</span>
      <select id={id} value={value} aria-label={label} aria-describedby={describedBy} disabled={disabled} data-testid={testId} onChange={(event) => onChange(event.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="caret" size={16} />
    </span>
  );
}

/** One of a list that grows with the restaurant: a plain choice while it is short, and one with a search once it is long. */
export function LongSelect({ id, name, value, onChange, options, testId }: {
  id: string;
  /** What is chosen, such as “Ingredient”. */
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  if (options.length <= LONG_LIST) return <Select id={id} value={value} onChange={onChange} options={options} testId={testId} />;
  const label = options.find((o) => o.value === value)?.label ?? '';
  // “Choose…” is what the button says while nothing is chosen, and not something to choose.
  const real = options.filter((o) => o.value !== '');
  return (
    <>
      <button type="button" id={id} className="d-picker" aria-haspopup="dialog" aria-label={`${name}, ${label}`} onClick={() => setOpen(true)} data-testid={testId}>
        <span>{label}</span>
        <Icon name="caret" size={16} />
      </button>
      {open ? <SearchSheet title={name} placeholder={t('Part of a name')} nothing={t('No ingredient matches.')} options={real} matching={(search) => namesMatching(real, (o) => o.label, search)} value={value} onPick={onChange} onClose={() => setOpen(false)} testId={testId} /> : null}
    </>
  );
}

export const wrongAmount = (text: string) => text.trim() !== '' && parseInput(text) === null;

/** An amount as typed, in the browser's own way of writing numbers, with its unit or a choice of units. */
export function AmountField({ label, value, onChange, unit, units, onUnit, unitTestId = 'unit-picker', hint, testId }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  unit: string;
  /** With more than one, the unit is a choice next to the amount. */
  units?: string[];
  onUnit?: (unit: string) => void;
  unitTestId?: string;
  hint?: string;
  testId?: string;
}) {
  const error = wrongAmount(value) ? notANumber() : null;
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => (
        <span className="s-amount">
          <input id={id} type="text" inputMode="decimal" autoComplete="off" value={value} aria-invalid={error ? true : undefined} aria-describedby={describedBy} data-testid={testId} onChange={(event) => onChange(event.target.value)} />
          {units && units.length > 1 && onUnit ? (
            <Select label={t('Unit')} value={unit} onChange={onUnit} options={units.map((u) => ({ value: u, label: unitLabel(u) }))} testId={unitTestId} />
          ) : unit ? (
            <span className="s-suffix">{unitLabel(unit)}</span>
          ) : null}
        </span>
      )}
    </Field>
  );
}

export function TextField({ label, value, onChange, hint, error, placeholder, maxLength = 120, testId }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  hint?: string;
  error?: string | null;
  placeholder?: string;
  maxLength?: number;
  testId?: string;
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => <input id={id} type="text" autoComplete="off" maxLength={maxLength} placeholder={placeholder} value={value} aria-describedby={describedBy} data-testid={testId} onChange={(event) => onChange(event.target.value)} />}
    </Field>
  );
}

/** An on/off row. The whole row is the control. */
export function Switch({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (on: boolean) => void; testId?: string }) {
  return (
    <label className="s-switch">
      <input type="checkbox" role="switch" checked={checked} data-testid={testId} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
      <span className="s-track" aria-hidden="true" />
    </label>
  );
}

export function StationSwitches({ stations, chosen, onChange, hint, warns = false, none = t('There are no stations yet. Add one under Setup, then Menu.'), testId }: {
  stations: Station[];
  chosen: ReadonlySet<string>;
  onChange: (chosen: Set<string>) => void;
  hint?: string;
  warns?: boolean;
  /** What to do while there is not a single station. */
  none?: string;
  testId: string;
}) {
  const hintId = useId();
  return (
    <fieldset className="s-group" aria-describedby={hint ? hintId : undefined}>
      <legend>{t('Stations that prepare it')}</legend>
      {stations.length === 0 ? <p className="quiet">{none}</p> : null}
      <div className="s-switches">
        {stations.map((station) => (
          <Switch
            key={station.id}
            label={station.label}
            checked={chosen.has(station.id)}
            testId={`${testId}-${station.label}`}
            onChange={(on) => {
              const next = new Set(chosen);
              if (on) next.add(station.id);
              else next.delete(station.id);
              onChange(next);
            }}
          />
        ))}
      </div>
      {hint ? <p id={hintId} className="o-note">{hint}</p> : null}
      {/* Its line stays, so what follows does not move when a station is switched on. */}
      {warns && stations.length > 0 ? (
        <p className="o-note tone-warning o-held" role="status" data-testid={`${testId}-none`}>
          {stations.some((station) => chosen.has(station.id)) ? null : t('No station · tickets will be blocked')}
        </p>
      ) : null}
    </fieldset>
  );
}

/** A button that waits cannot hold the keyboard. It gets it back before a sheet opens, so that closing the sheet leads back to it. */
export function giveBack(button: Element | null): void {
  if (document.activeElement === document.body && button instanceof HTMLElement) button.focus({ preventScroll: true });
}

/** What a list is searched for. It is kept in the address, so that coming back from a row finds the same list. */
export function useSearch(): [string, (search: string) => void] {
  const [query, setQuery] = useQuery();
  const kept = query.get('q') ?? '';
  const [search, setSearch] = useState(kept);
  useEffect(() => {
    if (search.trim() === kept) return;
    const timer = setTimeout(() => setQuery({ q: search.trim() }), 250);
    return () => clearTimeout(timer);
  });
  return [search, setSearch];
}

/** `placeholder`: what is searched for, such as “Ingredient”. */
export function SearchField({ label, placeholder, value, onChange, testId }: { label: string; placeholder: string; value: string; onChange: (search: string) => void; testId: string }) {
  return (
    <label className="o-search">
      <Icon name="search" size={18} />
      <input type="search" aria-label={label} placeholder={placeholder} autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} data-testid={testId} />
    </label>
  );
}

/** One of a few, side by side. */
export function Segments({ label, value, onChange, options, testId }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; testId?: string }) {
  const name = useId();
  return (
    <div className="s-segments" role="radiogroup" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <label key={o.value}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} data-testid={testId ? `${testId}-${o.value}` : undefined} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

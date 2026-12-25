// Small pieces the stock and setup screens share, on top of the owner kit.
import {
  ArrowCircleRight,
  ArrowUUpLeft,
  Bell,
  BookOpen,
  CaretDown,
  CheckCircle,
  CircleDashed,
  GitBranch,
  Hash,
  type IconWeight,
  ListBullets,
  ListNumbers,
  MagnifyingGlass,
  MinusCircle,
  Package,
  PaperPlaneTilt,
  PencilSimple,
  type Icon as PhosphorIcon,
  Plus,
  PushPin,
  Question,
  SealCheck,
  SquaresFour,
  Trash,
  X,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Badge, Banner, Sheet, type Tone } from '../../ui/parts.tsx';
import { Field, FormSheet, useActions } from '../kit.tsx';
import { Link } from '../router.tsx';
import { amount, parseInput, unitLabel } from './quantity.ts';
import type { Station, StockStatus } from './types.ts';
import { NOT_A_NUMBER } from './words.ts';

// The same family and weights as ui/parts.tsx: solid shapes, heavy strokes for small marks.
const GLYPHS = {
  add: [Plus, 'bold'],
  alerts: [Bell, 'fill'],
  recipe: [BookOpen, 'fill'],
  caret: [CaretDown, 'bold'],
  count: [ListNumbers, 'bold'],
  number: [Hash, 'bold'],
  done: [CheckCircle, 'fill'],
  finalize: [SealCheck, 'fill'],
  ingredient: [Package, 'fill'],
  list: [ListBullets, 'bold'],
  next: [ArrowCircleRight, 'fill'],
  pencil: [PencilSimple, 'fill'],
  pin: [PushPin, 'fill'],
  question: [Question, 'fill'],
  remove: [X, 'bold'],
  reverse: [ArrowUUpLeft, 'bold'],
  route: [GitBranch, 'bold'],
  search: [MagnifyingGlass, 'bold'],
  send: [PaperPlaneTilt, 'fill'],
  station: [SquaresFour, 'fill'],
  todo: [CircleDashed, 'bold'],
  under: [MinusCircle, 'fill'],
  waste: [Trash, 'fill'],
} as const satisfies Record<string, readonly [PhosphorIcon, IconWeight]>;

export type GlyphName = keyof typeof GLYPHS;

/** Decorative, as `Icon` is: the words next to it say the same thing. */
export function Glyph({ name, size = 20 }: { name: GlyphName; size?: number }) {
  const [Shape, weight] = GLYPHS[name];
  return <Shape className="icon" size={size} weight={weight} aria-hidden="true" focusable="false" />;
}

interface ActProps {
  title: string;
  glyph?: GlyphName;
  kind?: 'action' | 'plain' | 'danger';
  small?: boolean;
  pending?: boolean;
  disabled?: boolean;
  /** Said instead of the title when the title alone is not enough ("Remove Grill"). */
  label?: string;
  testId?: string;
}

/** A button with one of the glyphs above, or a link that looks like one. */
export function Act({ title, glyph, kind = 'action', small = false, pending = false, disabled = false, label, testId, ...how }: ActProps & ({ onClick: () => void } | { to: string })) {
  const className = `button button-${kind}${small ? ' button-small' : ''}`;
  const inside = (
    <>
      {pending ? <span className="spinner" aria-hidden="true" /> : glyph ? <Glyph name={glyph} /> : null}
      <span>{title}</span>
    </>
  );
  if ('to' in how) return <Link to={how.to} className={`${className} s-button-link`} aria-label={label} data-testid={testId}>{inside}</Link>;
  return (
    <button type="button" className={className} disabled={disabled || pending} aria-busy={pending || undefined} aria-label={label} data-testid={testId} onClick={how.onClick}>
      {inside}
    </button>
  );
}

/** Only a level that needs attention gets a badge in a list; the ingredient's own screen always says. */
export function StockBadge({ status }: { status: StockStatus }) {
  if (status === 'negative') return <Badge text="Below zero" tone="critical" icon="alertCircle" testId="stock-status" />;
  if (status === 'low') return <Badge text="Low" tone="warning" testId="stock-status" />;
  return <Badge text="In stock" tone="good" testId="stock-status" />;
}

/** A quantity whose unit steps back, so columns of numbers can be compared. */
export function Amount({ text, unit }: { text: string; unit: string }) {
  return (
    <>
      <span className="s-number">{amount(text, unit)}</span> <span className="s-unit">{unitLabel(unit)}</span>
    </>
  );
}

/** A line of words with a symbol, for a remark inside a card. */
export function Remark({ glyph, tone = 'neutral', children, testId }: { glyph: GlyphName; tone?: Tone; children: ReactNode; testId?: string }) {
  return (
    <p className={`s-remark tone-${tone}`} data-testid={testId}>
      <Glyph name={glyph} size={18} />
      <span>{children}</span>
    </p>
  );
}

/** A native select drawn like the other fields. */
export function Select({ id, value, onChange, options, label, describedBy, testId }: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  /** For a select without a visible label of its own. */
  label?: string;
  describedBy?: string;
  testId?: string;
}) {
  return (
    <span className="s-select">
      <select id={id} value={value} aria-label={label} aria-describedby={describedBy} data-testid={testId} onChange={(event) => onChange(event.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Glyph name="caret" size={16} />
    </span>
  );
}

export const wrongAmount = (text: string) => text.trim() !== '' && parseInput(text) === null;

/** An amount as typed, in the browser's own way of writing numbers, with its unit or a choice of units. */
export function AmountField({ label, value, onChange, unit, units, onUnit, hint, testId }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  unit: string;
  /** With more than one, the unit is a choice next to the amount. */
  units?: string[];
  onUnit?: (unit: string) => void;
  hint?: string;
  testId?: string;
}) {
  const error = wrongAmount(value) ? NOT_A_NUMBER : null;
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => (
        <span className="s-amount">
          <input id={id} type="text" inputMode="decimal" autoComplete="off" value={value} aria-invalid={error ? true : undefined} aria-describedby={describedBy} data-testid={testId} onChange={(event) => onChange(event.target.value)} />
          {units && units.length > 1 && onUnit ? (
            <Select label="Unit" value={unit} onChange={onUnit} options={units.map((u) => ({ value: u, label: unitLabel(u) }))} testId="unit-picker" />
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

export function StationSwitches({ stations, chosen, onChange, hint, testId }: { stations: Station[]; chosen: ReadonlySet<string>; onChange: (chosen: Set<string>) => void; hint?: string; testId: string }) {
  const hintId = useId();
  return (
    <fieldset className="s-group" aria-describedby={hint ? hintId : undefined}>
      <legend>Stations that prepare it</legend>
      {stations.length === 0 ? <p className="quiet">Add stations first.</p> : null}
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
    </fieldset>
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

/**
 * When a sheet goes away, the keyboard and the screen reader continue from the control that
 * opened it instead of the top of the page.
 */
export function useReturnFocus(): void {
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) opener.focus();
      });
    },
    [opener],
  );
}

/** The server needs at least three characters for a reason. */
export const reasonGiven = (text: string) => text.trim().length >= 3;

/** A reason: ready-made ones to tap, or the person's own words. */
export function ReasonField({ value, onChange, suggestions, hint }: { value: string; onChange: (text: string) => void; suggestions: string[]; hint: string }) {
  return (
    <div className="s-reason">
      <div className="chips" role="group" aria-label="Suggested reasons">
        {suggestions.map((suggestion) => (
          <button key={suggestion} type="button" className="chip" aria-pressed={value === suggestion} data-testid={`reason-choice-${suggestion}`} onClick={() => onChange(suggestion)}>
            {suggestion}
          </button>
        ))}
      </div>
      <Field label="Reason" hint={hint}>
        {(id, describedBy) => <textarea id={id} rows={2} maxLength={300} value={value} aria-describedby={describedBy} data-testid="reason-field" onChange={(event) => onChange(event.target.value)} />}
      </Field>
    </div>
  );
}

/** Asks for a reason before a change that is kept in the history. */
export function ReasonSheet({ title, message, confirm, suggestions, send, done, onClose }: {
  title: string;
  message: string;
  confirm: string;
  suggestions: string[];
  send: (reason: string) => Promise<unknown>;
  done: () => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const runner = useActions();
  const [reason, setReason] = useState('');
  return (
    <FormSheet
      title={title}
      confirm={confirm}
      disabled={!reasonGiven(reason)}
      runner={runner}
      onClose={onClose}
      testId="reason-sheet"
      submit={async () => {
        const ok = await runner.run('reasoned', () => send(reason.trim()));
        if (ok) done();
        return ok;
      }}
    >
      <p>{message}</p>
      <ReasonField value={reason} onChange={setReason} suggestions={suggestions} hint="At least three characters. The reason is kept in the history." />
    </FormSheet>
  );
}

/** Asks before something is thrown away. A refusal stays in the sheet. */
export function ConfirmSheet({ title, message, confirm, keep, send, done, onClose }: { title: string; message?: string; confirm: string; keep: string; send: () => Promise<unknown>; done?: () => void; onClose: () => void }) {
  useReturnFocus();
  const runner = useActions();
  const refusal = runner.feedback?.kind === 'error' ? runner.feedback.message : null;
  const go = async () => {
    if (!(await runner.run('confirm', send))) return;
    done?.();
    onClose();
  };
  return (
    <Sheet title={title} alert onClose={onClose} testId="confirm-sheet">
      {refusal ? <Banner tone="critical" text={refusal} testId="form-refusal" /> : null}
      {message ? <p>{message}</p> : null}
      <div className="sheet-actions">
        <Act title={keep} kind="plain" onClick={onClose} />
        <Act title={confirm} kind="danger" pending={runner.isPending('confirm')} onClick={() => void go()} testId="confirm-danger" />
      </div>
    </Sheet>
  );
}

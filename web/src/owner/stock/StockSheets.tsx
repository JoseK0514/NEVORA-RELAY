import { useState } from 'react';
import { reasonValid } from '../day/words.ts';
import { FormSheet, ReasonField, useActions, useOwner } from '../kit.tsx';
import { display, entryUnits, inputText, parseInput, unitLabel } from '../quantity.ts';
import { AmountField, Switch, TextField, wrongAmount } from './parts.tsx';
import type { Conversion, IngredientInfo } from './types.ts';

export type StockEntry =
  | { kind: 'receive' }
  | { kind: 'spoilage' }
  /** The second step of a count that was started earlier. */
  | { kind: 'count'; countId: string }
  /** A count recorded and applied in one step. */
  | { kind: 'countNow' };

const TITLES = { receive: 'Add stock', spoilage: 'Record waste', count: 'Record count', countNow: 'Record count' };
const CONFIRMS = { receive: 'Save', spoilage: 'Save', count: 'Record count', countNow: 'Record count' };

/** Entering an amount for a delivery, waste or a count, in the base unit or a pack size. */
export function StockEntrySheet({ entry, ingredient, conversions, onClose, done }: {
  entry: StockEntry;
  ingredient: IngredientInfo;
  conversions: Conversion[];
  onClose: () => void;
  /** Called with what the server answered once the entry is saved. */
  done: (result: Record<string, unknown> | undefined) => void;
}) {
  const owner = useOwner();
  const runner = useActions();
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState(ingredient.baseUnit);
  const [note, setNote] = useState('');
  const [ambiguous, setAmbiguous] = useState(false);
  const units = entryUnits(
    ingredient.baseUnit,
    conversions.map((c) => c.fromUnit),
  );
  const amount = parseInput(quantity);

  const send = (value: string) => {
    const what = { ingredientId: ingredient.id, unit };
    switch (entry.kind) {
      case 'receive':
        return owner.command('inventory.receive', { ...what, quantity: value, ...(note.trim() ? { note: note.trim() } : {}) });
      case 'spoilage':
        return owner.command('inventory.recordSpoilage', { ...what, quantity: value, reason: note.trim() });
      case 'count':
        return owner.command('inventory.recordCount', { countId: entry.countId, observedQuantity: value, unit, timing: ambiguous ? 'ambiguous' : 'confirmed' });
      case 'countNow':
        return owner.command('inventory.countNow', { ...what, observedQuantity: value });
    }
  };
  const submit = async () => {
    if (amount === null) return false;
    let result: Record<string, unknown> | undefined;
    const ok = await runner.run('stock', async () => {
      result = (await send(amount)).result;
    });
    if (ok) done(result);
    return ok;
  };

  return (
    <FormSheet title={TITLES[entry.kind]} confirm={CONFIRMS[entry.kind]} disabled={amount === null || (entry.kind === 'spoilage' && !reasonValid(note))} runner={runner} submit={submit} onClose={onClose} testId="stock-sheet">
      <p className="s-about">{ingredient.name}</p>
      <AmountField
        label="Quantity"
        value={quantity}
        onChange={setQuantity}
        unit={unit}
        units={units}
        onUnit={setUnit}
        hint={entry.kind === 'countNow' ? 'Enter what is on the shelf right now. On hand becomes this number, and the difference is recorded in the history. Stock held for open tickets stays held.' : undefined}
        testId="quantity-field"
      />
      {entry.kind === 'receive' ? <TextField label="Note (optional)" value={note} onChange={setNote} maxLength={300} testId="note-field" /> : null}
      {entry.kind === 'spoilage' ? (
        <ReasonField
          value={note}
          onChange={setNote}
          suggestions={['Out of date', 'Dropped', 'Damaged on delivery', 'Left out too long']}
          hint="For raw ingredients that were thrown away. Cooked food that was wasted is recorded on the ticket instead, so stock isn’t taken twice."
        />
      ) : null}
      {entry.kind === 'count' ? (
        <div>
          <Switch label="Stock moved while I was counting and I’m not sure it’s included" checked={ambiguous} onChange={setAmbiguous} testId="count-ambiguous" />
          <p className="o-note">If you’re not sure, the count is marked “Needs recount” instead of guessing.</p>
        </div>
      ) : null}
      {entry.kind === 'count' || entry.kind === 'countNow' ? <Counted name={ingredient.name} amount={amount === null ? null : display(amount, unit)} sets={entry.kind === 'countNow'} /> : null}
    </FormSheet>
  );
}

/** Right above the button that records it: which ingredient, how much, in which unit. Its line is there from the start. */
export function Counted({ name, amount, sets }: { name: string; amount: string | null; sets: boolean }) {
  return (
    <p className="s-counted" role="status" data-testid="counted">
      {amount === null ? (
        <span className="quiet">Enter what you counted.</span>
      ) : sets ? (
        <>
          Sets <strong>{name}</strong> to <strong>{amount.replaceAll(' ', '\u00a0')}</strong> on hand.
        </>
      ) : (
        <>
          Records <strong>{amount.replaceAll(' ', '\u00a0')}</strong> of <strong>{name}</strong>.
        </>
      )}
    </p>
  );
}

export function ConversionSheet({ ingredient, onClose, done }: { ingredient: IngredientInfo; onClose: () => void; done: (pack: { name: string; amount: string | null }) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [name, setName] = useState('');
  const [size, setSize] = useState('');
  const basePerUnit = parseInput(size);
  const submit = async () => {
    const ok = await runner.run('conversion', () => owner.command('inventory.setConversion', { ingredientId: ingredient.id, fromUnit: name.trim(), basePerUnit }));
    if (ok) done({ name: name.trim(), amount: basePerUnit });
    return ok;
  };
  return (
    <FormSheet title="Pack size" confirm="Save" disabled={!name.trim() || basePerUnit === null} runner={runner} submit={submit} onClose={onClose} testId="conversion-sheet">
      <TextField label="Pack name, e.g. case" value={name} onChange={setName} maxLength={40} testId="pack-name" />
      <AmountField
        label="In one pack"
        value={size}
        onChange={setSize}
        unit={ingredient.baseUnit}
        hint={`Lets you receive and count ${ingredient.name} by the pack. Stock is still kept in ${unitLabel(ingredient.baseUnit)}.`}
        testId="pack-amount"
      />
    </FormSheet>
  );
}

export function ThresholdSheet({ ingredient, onClose, done }: { ingredient: IngredientInfo; onClose: () => void; done: (level: string | null) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [level, setLevel] = useState(() => (ingredient.lowStockThreshold === null ? '' : inputText(ingredient.lowStockThreshold)));
  const submit = async () => {
    const ok = await runner.run('threshold', () => owner.command('inventory.updateIngredient', { ingredientId: ingredient.id, lowStockThreshold: parseInput(level) }));
    if (ok) done(parseInput(level));
    return ok;
  };
  return (
    <FormSheet title="Low-stock warning" confirm="Save" disabled={wrongAmount(level)} runner={runner} submit={submit} onClose={onClose} testId="threshold-sheet">
      <AmountField label="Warn when available is below" value={level} onChange={setLevel} unit={ingredient.baseUnit} hint="Leave empty to turn the warning off." testId="threshold-field" />
    </FormSheet>
  );
}

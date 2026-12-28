import { useState } from 'react';
import { t } from '../../i18n.ts';
import { tx } from '../../ui/words.tsx';
import { reasonValid } from '../day/words.ts';
import { FormSheet, ReasonField, useActions, useOwner } from '../kit.tsx';
import { entryUnits, inputText, parseInput, unitLabel } from '../quantity.ts';
import { AmountField, TextField, wrongAmount } from './parts.tsx';
import type { Conversion, IngredientInfo } from './types.ts';

export type StockEntry = { kind: 'receive' | 'spoilage' };

/** Entering an amount for a delivery or waste, in the base unit or a pack size. */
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
  const units = entryUnits(
    ingredient.baseUnit,
    conversions.map((c) => c.fromUnit),
  );
  const amount = parseInput(quantity);

  const send = (value: string) => {
    const what = { ingredientId: ingredient.id, unit };
    return entry.kind === 'receive'
      ? owner.command('inventory.receive', { ...what, quantity: value, ...(note.trim() ? { note: note.trim() } : {}) })
      : owner.command('inventory.recordSpoilage', { ...what, quantity: value, reason: note.trim() });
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
    <FormSheet title={entry.kind === 'receive' ? t('Add stock') : t('Record waste')} confirm={t('Save')} disabled={amount === null || (entry.kind === 'spoilage' && !reasonValid(note))} runner={runner} submit={submit} onClose={onClose} testId="stock-sheet">
      <p className="s-about">{ingredient.name}</p>
      <AmountField
        label={t('Quantity')}
        value={quantity}
        onChange={setQuantity}
        unit={unit}
        units={units}
        onUnit={setUnit}
        testId="quantity-field"
      />
      {entry.kind === 'receive' ? <TextField label={t('Note (optional)')} value={note} onChange={setNote} maxLength={300} testId="note-field" /> : null}
      {entry.kind === 'spoilage' ? (
        <ReasonField
          value={note}
          onChange={setNote}
          suggestions={[t('Out of date'), t('Dropped'), t('Damaged on delivery'), t('Left out too long')]}
          hint={t('For raw ingredients. Report cooked food on its ticket, so stock isn’t taken twice.')}
        />
      ) : null}
    </FormSheet>
  );
}

/** Right above the button that records it: which ingredient, how much, in which unit. Its line is there from the start. */
export function Counted({ name, amount, sets }: { name: string; amount: string | null; sets: boolean }) {
  return (
    <p className="s-counted" role="status" data-testid="counted">
      {amount === null ? (
        <span className="quiet">{t('Enter what you counted.')}</span>
      ) : sets ? (
        tx('Sets %@ to %@ on hand.', <strong>{name}</strong>, <strong>{amount.replaceAll(' ', '\u00a0')}</strong>)
      ) : (
        tx('Records %@ of %@.', <strong>{amount.replaceAll(' ', '\u00a0')}</strong>, <strong>{name}</strong>)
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
    <FormSheet title={t('Pack size')} confirm={t('Save')} disabled={!name.trim() || basePerUnit === null} runner={runner} submit={submit} onClose={onClose} testId="conversion-sheet">
      <TextField label={t('Pack name, e.g. case')} value={name} onChange={setName} maxLength={40} testId="pack-name" />
      <AmountField
        label={t('In one pack')}
        value={size}
        onChange={setSize}
        unit={ingredient.baseUnit}
        hint={t('Receive and count %@ by the pack. Relay still keeps stock in %@.', ingredient.name, unitLabel(ingredient.baseUnit))}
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
    <FormSheet title={t('Low-stock warning')} confirm={t('Save')} disabled={wrongAmount(level)} runner={runner} submit={submit} onClose={onClose} testId="threshold-sheet">
      <AmountField label={t('Warn when available is below')} value={level} onChange={setLevel} unit={ingredient.baseUnit} hint={t('Leave empty to turn the warning off.')} testId="threshold-field" />
    </FormSheet>
  );
}

/** Another name for the same ingredient. The server refuses one that another ingredient has. */
export function RenameSheet({ ingredient, onClose, done }: { ingredient: IngredientInfo; onClose: () => void; done: (name: string) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [name, setName] = useState(ingredient.name);
  const typed = name.trim();
  const submit = async () => {
    const ok = await runner.run('rename', () => owner.command('inventory.updateIngredient', { ingredientId: ingredient.id, name: typed }));
    if (ok) done(typed);
    return ok;
  };
  return (
    <FormSheet title={t('Rename')} confirm={t('Save')} disabled={!typed || typed === ingredient.name} runner={runner} submit={submit} onClose={onClose} testId="rename-sheet">
      <TextField label={t('Name')} value={name} onChange={setName} testId="rename-ingredient" />
    </FormSheet>
  );
}

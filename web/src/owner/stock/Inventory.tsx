import { useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, Row, Screen, Section, StockBadge, useActions, useLoad, useOwner } from '../kit.tsx';
import { BASE_UNITS, display, parseInput, unitLabel, usualWeight } from '../quantity.ts';
import type { Part } from '../skeleton.tsx';
import { AmountField, SearchField, Select, TextField, useSearch, wrongAmount } from './parts.tsx';
import type { InventoryIngredient, InventoryList } from './types.ts';
import { checkFirst, namesMatching, stockLine, theRest } from './words.ts';

const INVENTORY_SHAPE: Part[] = [{ as: 'search', end: false }, { rows: 6, detail: 1 }];

/** Stock by ingredient: what runs low first, then the rest by name. */
export function InventoryScreen() {
  const owner = useOwner();
  const load = useLoad<InventoryList>('/inventory');
  const runner = useActions();
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useSearch();
  const manage = owner.can('inventory.manage');
  return (
    <Screen
      title={t('Inventory')}
      load={load}
      waiting={INVENTORY_SHAPE}
      runner={runner}
      testId="inventory"
      actions={manage ? <ActionButton title={t('Add ingredient')} icon="plus" small onClick={() => setAdding(true)} testId="add-ingredient" /> : undefined}
    >
      {({ ingredients, missingCoverage }) => {
        const shown = namesMatching(ingredients, (i) => i.name, search);
        const low = checkFirst(shown);
        const rest = theRest(shown);
        return (
          <>
            {ingredients.length === 0 ? (
              <Section>
                <Empty title={t('No ingredients yet')} icon="package">
                  {t('Add the ingredients your recipes use, with what you have on hand today.')}
                  {manage ? <ActionButton title={t('Add ingredient')} onClick={() => setAdding(true)} testId="add-first-ingredient" /> : null}
                </Empty>
              </Section>
            ) : (
              <SearchField label={t('Search ingredients')} placeholder={t('Ingredient')} value={search} onChange={setSearch} testId="inventory-search" />
            )}
            {ingredients.length > 0 && shown.length === 0 ? (
              <Section>
                <Empty title={t('No results for “%@”', search.trim())}>{t('Check the spelling or try a new search.')}</Empty>
              </Section>
            ) : null}
            {low.length > 0 ? (
              <Section title={t('Running low')} testId="stock-low">
                <Ingredients of={low} />
              </Section>
            ) : null}
            {rest.length > 0 ? (
              // With nothing above it, it is simply the list.
              <Section title={low.length > 0 ? t('Everything else') : undefined} footer={t('These are estimates until you count.')} testId="stock-rest">
                <Ingredients of={rest} />
              </Section>
            ) : null}
            {search.trim() ? null : <WithoutRecipe dishes={missingCoverage} />}
            {adding ? <AddIngredientSheet onClose={() => setAdding(false)} done={(name, onHand) => runner.confirm(t('Ingredient added: %@, %@ on hand', name, onHand))} /> : null}
          </>
        );
      }}
    </Screen>
  );
}

const Ingredients = ({ of }: { of: InventoryIngredient[] }) =>
  of.map((ingredient) => (
    <Row
      key={ingredient.id}
      to={`/inventory/${ingredient.id}`}
      named={ingredient.name}
      title={ingredient.name}
      detail={<span className="s-tabular">{stockLine(ingredient)}</span>}
      // Low is what its section says. These two ask for something else.
      trailing={ingredient.quarantined ? <Badge text={t('Needs recovery review')} tone="critical" /> : ingredient.status === 'negative' ? <StockBadge status={ingredient.status} /> : undefined}
      testId={`ingredient-${ingredient.name}`}
    />
  ));

/** The dishes stock leaves out are finished in Menu. Somebody who may see stock but not the menu reads which they are, and the recipes, from here. */
function WithoutRecipe({ dishes }: { dishes: InventoryList['missingCoverage'] }) {
  const seesMenu = useOwner().canAny(['recipes.manage', 'config.manage', 'pos.manage']);
  const count = dishes.filter((dish) => dish.missingRecipe).length;
  if (seesMenu)
    return count === 0 ? null : (
      <Section>
        <Row title={count === 1 ? t('1 dish doesn’t track stock') : t('%lld dishes don’t track stock', count)} to="/menu?show=without-recipe" testId="missing-coverage" />
      </Section>
    );
  return (
    <>
      <Section>
        <Row icon="book" title={t('Recipes')} to="/recipes" testId="inventory-recipes" />
      </Section>
      {dishes.length > 0 ? (
        <Section title={t('Menu items not fully set up')} footer={t('The owner or a manager can finish them in Menu.')} testId="not-set-up">
          {dishes.map((dish) => (
            <Row
              key={dish.menuItemId}
              title={dish.name}
              detail={
                <>
                  {dish.missingRecipe ? <span className="s-line">{t('No recipe · stock not tracked')}</span> : null}
                  {dish.unrouted ? <span className="s-line">{t('No station · tickets will be blocked')}</span> : null}
                </>
              }
            />
          ))}
        </Section>
      ) : null}
    </>
  );
}

function AddIngredientSheet({ onClose, done }: { onClose: () => void; done: (name: string, onHand: string) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(usualWeight);
  const [opening, setOpening] = useState('');
  const [threshold, setThreshold] = useState('');
  const submit = async () => {
    const onHand = parseInput(opening);
    const warnBelow = parseInput(threshold);
    const ok = await runner.run('add', () =>
      owner.command('inventory.createIngredient', {
        name: name.trim(),
        baseUnit: unit,
        ...(onHand ? { openingQuantity: onHand, openingUnit: unit } : {}),
        ...(warnBelow ? { lowStockThreshold: warnBelow } : {}),
      }),
    );
    if (ok) done(name.trim(), display(onHand ?? '0', unit));
    return ok;
  };
  return (
    <FormSheet title={t('Add ingredient')} confirm={t('Add')} disabled={!name.trim() || wrongAmount(opening) || wrongAmount(threshold)} runner={runner} submit={submit} onClose={onClose} testId="add-ingredient-sheet">
      <TextField label={t('Name')} value={name} onChange={setName} testId="ingredient-name" />
      <UnitField value={unit} onChange={setUnit} hint={t('You can’t change this unit later. You can add pack sizes.')} testId="ingredient-unit" />
      <AmountField label={t('On hand now')} value={opening} onChange={setOpening} unit={unit} testId="ingredient-opening" />
      <AmountField label={t('Warn when below')} value={threshold} onChange={setThreshold} unit={unit} testId="ingredient-threshold" />
    </FormSheet>
  );
}

/** The unit an ingredient is tracked in, for good. */
export function UnitField({ value, onChange, hint, testId }: { value: string; onChange: (unit: string) => void; hint?: string; testId: string }) {
  return (
    <Field label={t('Tracked in')} hint={hint}>
      {(id, describedBy) => <Select id={id} describedBy={describedBy} value={value} onChange={onChange} options={BASE_UNITS.map((u) => ({ value: u, label: unitLabel(u) }))} testId={testId} />}
    </Field>
  );
}

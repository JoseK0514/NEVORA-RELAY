import { useEffect, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Icon } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, LinkButton, Row, Screen, Section, StockBadge, useActions, useLoad, useOwner } from '../kit.tsx';
import { amount, BASE_UNITS, display, parseInput, unitLabel, usualWeight } from '../quantity.ts';
import { Link, useQuery } from '../router.tsx';
import type { Part } from '../skeleton.tsx';
import { Amount, AmountField, Remark, Segments, Select, TextField, wrongAmount } from './parts.tsx';
import type { InventoryIngredient, InventoryList } from './types.ts';
import { shownIngredients } from './words.ts';

const INVENTORY_SHAPE: Part[] = [{ as: 'search' }, { as: 'stock', rows: 6 }];

/** Stock by ingredient. On hand, reserved and available are always three separate numbers. */
export function InventoryScreen() {
  const owner = useOwner();
  const load = useLoad<InventoryList>('/inventory');
  const runner = useActions();
  const [adding, setAdding] = useState(false);
  // In the address, so that coming back from an ingredient finds the same list.
  const [query, setQuery] = useQuery();
  const filter = query.get('show') === 'attention' ? 'attention' : 'all';
  const setFilter = (next: string) => setQuery({ show: next === 'all' ? '' : next });
  const [search, setSearch] = useState(() => query.get('q') ?? '');
  const kept = query.get('q') ?? '';
  useEffect(() => {
    if (search.trim() === kept) return;
    const timer = setTimeout(() => setQuery({ q: search.trim() }), 250);
    return () => clearTimeout(timer);
  });
  return (
    <Screen
      title={t('Inventory')}
      load={load}
      waiting={INVENTORY_SHAPE}
      runner={runner}
      testId="inventory"
      actions={
        <>
          {owner.canAny(['recipes.manage', 'config.manage', 'inventory.view']) ? <LinkButton title={t('Recipes')} icon="book" small to="/recipes" testId="inventory-recipes" /> : null}
          {owner.can('inventory.manage') ? <ActionButton title={t('Add ingredient')} icon="plus" small onClick={() => setAdding(true)} testId="add-ingredient" /> : null}
        </>
      }
    >
      {(inventory) => {
        const shown = shownIngredients(inventory.ingredients, filter === 'attention', search);
        const long = shown.some((i) => [i.onHand, i.reserved, i.available].some((text) => amount(text).length > 9));
        return (
          <>
            {inventory.ingredients.length === 0 ? (
              <Section>
                <Empty title={t('No ingredients yet')} icon="package">
                  {t('Add the ingredients your recipes use, with what you have on hand today.')}
                  {owner.can('inventory.manage') ? <ActionButton title={t('Add ingredient')} onClick={() => setAdding(true)} testId="add-first-ingredient" /> : null}
                </Empty>
              </Section>
            ) : (
              <>
                <div className="s-tools">
                  <label className="o-search">
                    <span className="sr-only">{t('Search ingredients')}</span>
                    <Icon name="search" size={18} />
                    <input type="search" placeholder={t('Ingredient')} autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} data-testid="inventory-search" />
                  </label>
                  <Segments label={t('Show')} value={filter} onChange={setFilter} options={[{ value: 'all', label: t('All') }, { value: 'attention', label: t('Stock alerts') }]} testId="inventory-filter" />
                </div>
                <Section footer={t('These are estimates until you count.')}>
                  {shown.length > 0 ? (
                    <div className={long ? 's-stock-list s-stock-long' : 's-stock-list'}>
                      <div className="s-stock s-stock-head" aria-hidden="true">
                        <span>{t('Ingredient')}</span>
                        <span>{t('On hand')}</span>
                        <span>{t('Reserved')}</span>
                        <span>{t('Available')}</span>
                      </div>
                      <ul>
                        {shown.map((ingredient) => (
                          <li key={ingredient.id}>
                            <IngredientRow ingredient={ingredient} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : search.trim() ? (
                    <Empty title={t('No results for “%@”', search.trim())}>{t('Check the spelling or try a new search.')}</Empty>
                  ) : (
                    <Remark icon="done" tone="good" testId="no-alerts">{t('No stock alerts')}</Remark>
                  )}
                </Section>
              </>
            )}
            {inventory.missingCoverage.length > 0 ? (
              <Section title={t('Menu items not fully set up')} testId="missing-coverage">
                {inventory.missingCoverage.map((item) => (
                  <Row
                    key={item.menuItemId}
                    title={item.name}
                    detail={
                      <>
                        {item.missingRecipe ? <span className="s-lack"><Icon name="question" size={16} /> {t('No recipe: selling this doesn’t change stock')}</span> : null}
                        {item.unrouted ? <span className="s-lack"><Icon name="routing" size={16} /> {t('No station: tickets for this are blocked')}</span> : null}
                      </>
                    }
                  />
                ))}
                {owner.canAny(['recipes.manage', 'config.manage']) ? <Row title={t('Fix in Menu and routing')} to="/setup/menu" testId="fix-coverage" /> : null}
              </Section>
            ) : null}
            {adding ? <AddIngredientSheet onClose={() => setAdding(false)} done={(name, onHand) => runner.confirm(t('Ingredient added: %@, %@ on hand', name, onHand))} /> : null}
          </>
        );
      }}
    </Screen>
  );
}

function IngredientRow({ ingredient }: { ingredient: InventoryIngredient }) {
  const { baseUnit: unit, status } = ingredient;
  const tone = status === 'negative' ? ' tone-critical' : status === 'low' ? ' tone-warning' : '';
  return (
    <Link to={`/inventory/${ingredient.id}`} named={ingredient.name} className="s-stock o-row-link" data-testid={`ingredient-${ingredient.name}`}>
      <span className="s-stock-name">
        <strong>{ingredient.name}</strong>
        {status === 'negative' || status === 'low' ? <StockBadge status={status} /> : null}
        {ingredient.openCountId ? <Badge text={t('Count in progress')} tone="info" /> : null}
        {ingredient.quarantined ? <Badge text={t('Needs recovery review')} tone="critical" /> : null}
      </span>
      <span className="s-cell">
        <span className="s-cell-label">{t('On hand')}</span> <span><Amount text={ingredient.onHand} unit={unit} /></span>
      </span>
      <span className="s-cell">
        <span className="s-cell-label">{t('Reserved')}</span> <span><Amount text={ingredient.reserved} unit={unit} /></span>
      </span>
      <span className={`s-cell s-cell-main${tone}`}>
        <span className="s-cell-label">{t('Available')}</span> <span><Amount text={ingredient.available} unit={unit} /></span>
      </span>
    </Link>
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

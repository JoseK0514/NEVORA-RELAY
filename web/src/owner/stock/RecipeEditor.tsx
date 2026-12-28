import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Banner, Icon } from '../../ui/parts.tsx';
import { Field, FormSheet, useActions, useOwner } from '../kit.tsx';
import { entryUnits, usualWeight } from '../quantity.ts';
import { UnitField } from './Inventory.tsx';
import { AmountField, LongSelect, Remark, Select, TextField } from './parts.tsx';
import { type ComponentDraft, draftOf, emptyComponent, NO_RULE, publishable, type RecipeDraft, RecipePublisher, type RuleDraft, type RuleEffect } from './recipe.ts';
import type { InventoryIngredient, InventoryList, MenuCatalog, Recipe } from './types.ts';

const effects = (): { value: RuleEffect; label: string }[] => [
  { value: 'unset', label: t('Not decided') },
  { value: 'none', label: t('No stock change') },
  { value: 'add', label: t('Adds an ingredient') },
  { value: 'remove', label: t('Removes an ingredient') },
];

interface Lookups {
  ingredients: InventoryIngredient[];
  modifiers: { externalModifierId: string; name: string }[];
}

/** The dish a recipe is for. `sold: false`: the POS dropped it, though its orders are still here. */
export interface Dish {
  id: string;
  name: string;
  sold?: boolean;
}

/**
 * Publishes a new recipe or a new version of one. With `menuItem`, publishing also links the two,
 * so the item tracks stock from the next ticket on. The server checks units and quantities.
 */
export function RecipeEditor({ existing, menuItem = null, atModifiers = false, sharedWith = [], reread, onClose, done }: {
  existing: Recipe | null;
  menuItem?: Dish | null;
  /** Opened to decide a modifier: go to that part. */
  atModifiers?: boolean;
  /** Opened from one dish: the others that this recipe is for. */
  sharedWith?: string[];
  /** Reads the recipes again before this closes, so the next edit starts from the version just published. */
  reread?: () => Promise<unknown>;
  onClose: () => void;
  /** Called with the recipe that was published, and its name. */
  done: (recipeId: string | null, name: string) => void;
}) {
  const owner = useOwner();
  const runner = useActions();
  const [draft, setDraft] = useState<RecipeDraft>(() => draftOf(existing, menuItem));
  const [publisher] = useState(() => new RecipePublisher((type, payload) => owner.command(type, payload), existing?.id ?? null, menuItem?.id ?? null));
  // Publishing waits for the ingredients and the POS modifiers: a version published without them
  // would leave out rules this screen could not show.
  const [lookups, setLookups] = useState<Lookups | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creatingFor, setCreatingFor] = useState<number | null>(null);
  const top = useRef<HTMLDivElement>(null);

  const loadLookups = useCallback(async () => {
    setLoadError(null);
    try {
      const [inventory, menu] = await Promise.all([owner.get<InventoryList>('/inventory'), owner.get<MenuCatalog>('/menu')]);
      setLookups({ ingredients: inventory.ingredients, modifiers: menu.modifiers });
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [owner]);
  useEffect(() => void loadLookups(), [loadLookups]);

  // A refusal is written at the top of the sheet, which may be scrolled out of sight.
  const refused = runner.feedback?.kind === 'error' ? runner.feedback.id : null;
  useEffect(() => {
    if (refused !== null) top.current?.closest('dialog')?.scrollTo({ top: 0 });
  }, [refused]);

  const rules = useRef<HTMLElement>(null);
  const loaded = lookups !== null;
  useEffect(() => {
    if (loaded && atModifiers) rules.current?.scrollIntoView({ block: 'start' });
  }, [loaded, atModifiers]);

  const ingredients = lookups?.ingredients ?? [];
  // A rule for a modifier that has left the POS menu is still part of this recipe: show it too.
  const modifiers = useMemo(() => {
    const listed = lookups?.modifiers ?? [];
    const known = new Set(listed.map((m) => m.externalModifierId));
    const gone = (existing?.modifierRules ?? []).filter((r) => !known.has(r.externalModifierId)).map((r) => ({ externalModifierId: r.externalModifierId, name: r.modifierName ?? r.externalModifierId }));
    return lookups ? [...listed, ...gone] : [];
  }, [lookups, existing]);

  const change = (key: number, patch: Partial<ComponentDraft>) => setDraft((d) => ({ ...d, components: d.components.map((c) => (c.key === key ? { ...c, ...patch } : c)) }));
  const setRule = (id: string, patch: Partial<RuleDraft>) => setDraft((d) => ({ ...d, rules: { ...d.rules, [id]: { ...(d.rules[id] ?? NO_RULE), ...patch } } }));

  const createIngredient = async (key: number, name: string, baseUnit: string) => {
    const ok = await runner.run('create-ingredient', async () => {
      const receipt = await owner.command('inventory.createIngredient', { name, baseUnit });
      const inventory = await owner.get<InventoryList>('/inventory');
      setLookups((l) => l && { ...l, ingredients: inventory.ingredients });
      const id = receipt.result?.ingredientId;
      if (typeof id === 'string') change(key, { ingredientId: id, unit: baseUnit });
    });
    if (ok) setCreatingFor(null);
  };

  const submit = async () => {
    const ok = await runner.run('publish', async () => {
      await publisher.publish(draft, ingredients);
      await reread?.();
    });
    if (ok) done(publisher.recipeId, draft.name.trim());
    return ok;
  };

  const options = [{ value: '', label: t('Choose…') }, ...ingredients.map((i) => ({ value: i.id, label: i.name }))];
  const nameHint = existing
    ? sharedWith.length > 0
      ? t('Also changes %@. Open tickets keep the version they started with.', sharedWith.join(', '))
      : t('Open tickets keep the version they started with.')
    : menuItem
      ? menuItem.sold === false
        ? t('The POS no longer sells %@. This recipe counts the stock of its orders that nobody has started.', menuItem.name)
        : t('Publishing links this recipe to %@, so selling it reserves and uses the stock below.', menuItem.name)
      : undefined;

  return (
    <FormSheet
      title={menuItem?.name ?? (existing ? t('New version') : t('New recipe'))}
      confirm={t('Publish')}
      disabled={!lookups || !publishable(draft, ingredients)}
      runner={runner}
      submit={submit}
      onClose={onClose}
      testId="recipe-editor"
    >
      <div className="s-editor" ref={top}>
        {loadError ? (
          <div className="s-blocked">
            <Banner tone="critical" text={loadError} action={t('Try again')} onAction={() => void loadLookups()} testId="recipe-lookups-error" />
            <p className="o-note">{t('You can publish once the ingredients and modifiers load.')}</p>
          </div>
        ) : null}

        <TextField label={t('Recipe name')} value={draft.name} onChange={(name) => setDraft((d) => ({ ...d, name }))} hint={nameHint} testId="recipe-name" />

        <section className="s-part" aria-labelledby="editor-uses">
          <h3 id="editor-uses">{t('One portion uses')}</h3>
          {/* Beside the heading, so the fields stay where they are when it leaves. */}
          {!lookups && !loadError ? (
            <p className="quiet small s-lookups" role="status">
              <span className="spinner" aria-hidden="true" /> {t('Loading ingredients and modifiers…')}
            </p>
          ) : null}
          <div className="s-panel">
            {draft.components.map((component, i) => {
              const chosen = ingredients.find((x) => x.id === component.ingredientId);
              return (
                <div key={component.key} className="s-component" role="group" aria-label={chosen?.name ?? t('Ingredient %lld', i + 1)} data-testid="component">
                  <div className="s-pair">
                    <Field label={t('Ingredient')}>
                      {(id) => (
                        <LongSelect
                          id={id}
                          name={t('Ingredient')}
                          value={component.ingredientId}
                          onChange={(ingredientId) => change(component.key, { ingredientId, unit: ingredients.find((x) => x.id === ingredientId)?.baseUnit ?? '' })}
                          // Before the list is here, or if it has left the list, the line keeps the name it came with.
                          options={component.ingredientId && !chosen ? [...options, { value: component.ingredientId, label: existing?.components.find((c) => c.ingredientId === component.ingredientId)?.ingredient ?? t('Ingredient') }] : options}
                          testId="component-ingredient"
                        />
                      )}
                    </Field>
                    <AmountField label={t('Amount')} value={component.quantity} onChange={(quantity) => change(component.key, { quantity })} unit={component.unit} units={unitsWith(component.unit, chosen?.baseUnit)} onUnit={(unit) => change(component.key, { unit })} unitTestId="component-unit" testId="component-amount" />
                    {draft.components.length > 1 ? (
                      <button type="button" className="s-remove" aria-label={chosen ? t('Remove %@', chosen.name) : t('Remove ingredient %lld', i + 1)} title={t('Remove')} data-testid="component-remove" onClick={() => setDraft((d) => ({ ...d, components: d.components.filter((c) => c.key !== component.key) }))}>
                        <Icon name="close" size={18} />
                      </button>
                    ) : null}
                  </div>
                  {creatingFor === component.key ? (
                    <NewIngredient
                      taken={ingredients.map((x) => x.name)}
                      pending={runner.isPending('create-ingredient')}
                      onCreate={(name, unit) => void createIngredient(component.key, name, unit)}
                      onCancel={() => setCreatingFor(null)}
                    />
                  ) : !component.ingredientId && lookups && owner.can('inventory.manage') ? (
                    // An ingredient that is not in Inventory yet is created here, with its unit.
                    <div>
                      <ActionButton title={t('Not in the list? Create it')} icon="plus" kind="plain" small onClick={() => setCreatingFor(component.key)} testId="component-new" />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div>
            <ActionButton title={t('Add ingredient')} icon="plus" kind="plain" small onClick={() => setDraft((d) => ({ ...d, components: [...d.components, emptyComponent()] }))} testId="add-component" />
          </div>
        </section>

        {modifiers.length > 0 ? (
          <section className="s-part s-rules" ref={rules} aria-labelledby="editor-modifiers">
            <h3 id="editor-modifiers">{t('Modifiers')}</h3>
            <p className="o-note">{t('Relay doesn’t count stock for a modifier left as “Not decided”.')}</p>
            <div className="s-panel">
              {modifiers.map((modifier) => (
                <RuleEditor key={modifier.externalModifierId} modifier={modifier} rule={draft.rules[modifier.externalModifierId] ?? NO_RULE} ingredients={ingredients} options={options} onChange={(patch) => setRule(modifier.externalModifierId, patch)} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </FormSheet>
  );
}

/** The choices beside an amount. A recipe written with a pack size keeps it until someone picks something else. */
function unitsWith(unit: string, baseUnit = ''): string[] {
  const known = entryUnits(baseUnit);
  return !unit || known.includes(unit) ? known : [unit, ...known];
}

function RuleEditor({ modifier, rule, ingredients, options, onChange }: {
  modifier: { externalModifierId: string; name: string };
  rule: RuleDraft;
  ingredients: InventoryIngredient[];
  options: { value: string; label: string }[];
  onChange: (patch: Partial<RuleDraft>) => void;
}) {
  const adjusts = rule.effect === 'add' || rule.effect === 'remove';
  const ingredient = ingredients.find((i) => i.id === rule.ingredientId);
  const missing = adjusts && rule.ingredientId !== '' && !ingredient;
  return (
    <div className="s-component" role="group" aria-label={modifier.name}>
      <Field label={modifier.name}>
        {(id) => <Select id={id} value={rule.effect} onChange={(effect) => onChange({ effect: effect as RuleEffect })} options={effects()} testId={`rule-${modifier.externalModifierId}`} />}
      </Field>
      {adjusts ? (
        <div className="s-pair">
          <Field label={t('Ingredient')}>
            {(id) => <LongSelect id={id} name={t('Ingredient')} value={missing ? '' : rule.ingredientId} onChange={(ingredientId) => onChange({ ingredientId, unit: ingredients.find((i) => i.id === ingredientId)?.baseUnit })} options={options} testId={`rule-ingredient-${modifier.externalModifierId}`} />}
          </Field>
          <AmountField label={t('Amount')} value={rule.quantity} onChange={(quantity) => onChange({ quantity })} unit={rule.unit || ingredient?.baseUnit || ''} units={unitsWith(rule.unit ?? '', ingredient?.baseUnit)} onUnit={(unit) => onChange({ unit })} unitTestId={`rule-unit-${modifier.externalModifierId}`} testId={`rule-amount-${modifier.externalModifierId}`} />
        </div>
      ) : null}
      {missing ? <Remark icon="question" tone="warning">{t('The ingredient this rule used is no longer in Inventory. Choose another one, or change what this modifier does.')}</Remark> : null}
    </div>
  );
}

/**
 * Name and unit for an ingredient that does not exist yet. What is on the shelf is typed later,
 * in the opening count, so nothing here guesses a quantity.
 */
function NewIngredient({ taken, pending, onCreate, onCancel }: { taken: string[]; pending: boolean; onCreate: (name: string, unit: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(usualWeight);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector('input')?.focus(), []);
  const wanted = name.trim();
  const exists = taken.some((n) => n.toLocaleLowerCase() === wanted.toLocaleLowerCase());
  const ready = wanted !== '' && !exists && !pending;
  return (
    <div
      className="s-new"
      ref={box}
      onKeyDown={(event) => {
        // Return creates the ingredient; it must not publish the recipe around it.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (ready) onCreate(wanted, unit);
      }}
    >
      <div className="s-pair">
        <TextField label={t('New ingredient name')} value={name} onChange={setName} error={exists ? t('%@ is already in the list. Choose it above.', wanted) : null} testId="new-ingredient-name" />
        <UnitField value={unit} onChange={setUnit} hint={t('You can’t change this unit later. You can add pack sizes.')} testId="new-ingredient-unit" />
      </div>
      <div className="s-inset-row">
        <ActionButton title={t('Create ingredient')} small pending={pending} disabled={!ready} onClick={() => onCreate(wanted, unit)} testId="new-ingredient-create" />
        <ActionButton title={t('Cancel')} kind="plain" small onClick={onCancel} />
      </div>
    </div>
  );
}

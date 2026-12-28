import { type ReactNode, useId, useState } from 'react';
import { t } from '../../i18n.ts';
import { ActionButton, Badge, Banner, Icon } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, type Loaded, Row, Screen, Section, together, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { useQuery } from '../router.tsx';
import { useBackToSetup } from '../setup.ts';
import { alsoUsing, categoryName, coverage, dishes, found, shared, stationNames, uses, waiting } from './menu-book.ts';
import { Remark, SearchField, Segments, Select, StationSwitches, useSearch } from './parts.tsx';
import { RecipeEditor } from './RecipeEditor.tsx';
import type { MenuCatalog, MenuCategory, MenuItem, Recipe, RecipeList, Station } from './types.ts';
import { inOrder, itemTitle, withOrders } from './words.ts';

const MENU_SHAPE: Part[] = [{ as: 'search', foot: true }, { title: true, rows: 4, detail: 1 }, { title: true, rows: 3, detail: 1 }];

type Editing = { category: MenuCategory } | { dish: MenuItem };

/** The menu on one page: where each dish is made and what it uses. The dishes come from the POS. */
export function MenuScreen() {
  const owner = useOwner();
  const canEdit = owner.canAny(['config.manage', 'recipes.manage']);
  const maySeeRecipes = canEdit || owner.can('inventory.view');
  const load = useLoad<MenuCatalog>('/menu');
  const recipes = useLoad<RecipeList>(maySeeRecipes ? '/recipes' : null);
  const runner = useActions();
  const back = useBackToSetup();
  const [query, setQuery] = useQuery();
  const show = query.get('show') === 'without-recipe' ? 'without-recipe' : 'all';
  const [search, setSearch] = useSearch();
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    // Without the recipes the menu is still the menu: a dish then has its recipe's name in place of its ingredients.
    <Screen title={t('Menu')} back={back} load={together(load, maySeeRecipes ? recipes : null)} also={recipes.data} waiting={MENU_SHAPE} runner={runner} testId="menu">
      {(menu) => {
        const { stations } = menu;
        const listed = found(menu, search, show);
        const needs = show === 'all' && !search.trim() && stations.length > 0 ? waiting(menu) : [];
        return (
          <>
            {menu.items.length === 0 ? (
              <Section>
                <Empty title={t('No menu items')} icon="list">
                  {t('Connect the POS and import its menu first.')}
                </Empty>
              </Section>
            ) : (
              <>
                <div className="s-tools">
                  <SearchField label={t('Search the menu')} placeholder={t('Dish')} value={search} onChange={setSearch} testId="menu-search" />
                  <Segments label={t('Show')} value={show} onChange={(next) => setQuery({ show: next === 'all' ? '' : next })} options={[{ value: 'all', label: t('All') }, { value: 'without-recipe', label: t('No recipe') }]} testId="menu-filter" />
                  <p className="s-tools-note" data-testid="coverage-summary">{coverage(menu)}</p>
                </div>
                {stations.length === 0 ? (
                  <Section>
                    <Row title={t('No stations yet')} detail={t('Add your stations, then choose where each dish goes.')} to={owner.can('config.manage') ? '/setup/stations' : undefined} testId="menu-add-stations" />
                  </Section>
                ) : null}
                {needs.length > 0 ? (
                  <Section title={t('Needs a station')} footer={t('Their tickets can’t reach the kitchen until you choose one.')} testId="needs-station">
                    {needs.map(({ category, dish }) => (
                      <Row
                        key={dish?.id ?? `category-${category?.name}`}
                        title={dish ? itemTitle(dish) : categoryName(category as MenuCategory)}
                        detail={category ? dishes(category.items) : undefined}
                        onClick={canEdit ? () => setEditing(dish ? { dish } : { category: category as MenuCategory }) : undefined}
                        trailing={canEdit ? <span className="s-invite">{t('Choose station')}</span> : undefined}
                        testId={dish ? `needs-station-${dish.name}` : `needs-category-${category?.name ?? 'none'}`}
                      />
                    ))}
                  </Section>
                ) : null}
                {listed.length === 0 ? (
                  <Section>
                    {search.trim() ? (
                      <Empty title={t('No results for “%@”', search.trim())}>{t('Check the spelling or try a new search.')}</Empty>
                    ) : (
                      <Remark icon="done" tone="good" testId="menu-all-tracked">{t('Every dish has a recipe')}</Remark>
                    )}
                  </Section>
                ) : null}
                {listed.map(({ category, dishes: inCategory }) => {
                  const goesTo = shared(category, stations);
                  return (
                    <Chapter key={category.name ?? ''} category={category} goesTo={goesTo} onStations={canEdit && stations.length > 0 ? () => setEditing({ category }) : undefined}>
                      {inCategory.map((dish) => (
                        <Row
                          key={dish.id}
                          title={itemTitle(dish)}
                          detail={
                            <>
                              <span className="s-line">{uses(dish, recipes.data?.recipes ?? null) ?? t('No recipe · stock not tracked')}</span>
                              {/* The name of the category says it when all its dishes go to the same place. */}
                              {goesTo === null && dish.stationIds.length > 0 ? <span className="s-line">{t('Goes to %@', stationNames(dish.stationIds, stations))}</span> : null}
                            </>
                          }
                          trailing={
                            <span className="s-opens">
                              {/* Without a recipe a dish still works: only a missing station stops its tickets. */}
                              {dish.stationIds.length === 0 && stations.length > 0 ? <Badge text={t('No station')} tone="warning" /> : null}
                              {canEdit ? <Icon name="chevron" size={16} /> : null}
                            </span>
                          }
                          onClick={canEdit ? () => setEditing({ dish }) : undefined}
                          testId={`menu-${dish.name}`}
                        />
                      ))}
                    </Chapter>
                  );
                })}
              </>
            )}
            <Section>
              <Row icon="grid" title={t('Stations')} to="/setup/stations" testId="menu-stations" />
              {/* Also those for dishes that are not on the menu. */}
              {maySeeRecipes ? <Row icon="book" title={t('All recipes')} to="/recipes" testId="menu-all-recipes" /> : null}
            </Section>
            {editing && 'category' in editing ? (
              <CategorySheet
                category={editing.category}
                stations={stations}
                onClose={() => setEditing(null)}
                done={(updated) => runner.confirm(withOrders(editing.category.items === 1 ? t('1 dish sent to its stations') : t('%lld dishes sent to their stations', editing.category.items), updated))}
              />
            ) : null}
            {editing && 'dish' in editing ? <DishSheet dish={editing.dish} menu={menu} recipes={recipes} onClose={() => setEditing(null)} done={(updated) => runner.confirm(withOrders(t('%@ saved', editing.dish.name), updated))} /> : null}
          </>
        );
      }}
    </Screen>
  );
}

/** The dishes of one category, under its name and where they all go, with the button that sends all of them somewhere. */
function Chapter({ category, goesTo, onStations, children }: { category: MenuCategory; goesTo: string | null; onStations?: () => void; children: ReactNode }) {
  const id = useId();
  const name = categoryName(category);
  return (
    <section className="o-section" aria-labelledby={id}>
      <div className="s-part-head">
        <h2 id={id}>{goesTo ? `${name} · ${goesTo}` : name}</h2>
        {onStations ? (
          <button type="button" className="s-head-button" aria-label={t('Stations for %@', name)} onClick={onStations} data-testid={`category-${category.name ?? 'none'}`}>
            {t('Stations')}
          </button>
        ) : null}
      </div>
      <div className="o-card">{children}</div>
    </section>
  );
}

/** The stations for one category of the menu. */
function CategorySheet({ category, stations, onClose, done }: { category: MenuCategory; stations: Station[]; onClose: () => void; done: (ordersUpdated: unknown) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(category.stationIds ?? []));
  const stationIds = inOrder(chosen, stations);
  const submit = async () => {
    let updated: unknown;
    const ok = await runner.run('route', async () => {
      updated = (await owner.command('config.routeCategory', { category: category.name, stationIds })).result?.ordersUpdated;
    });
    if (ok) done(updated);
    return ok;
  };
  return (
    <FormSheet title={categoryName(category)} confirm={t('Save')} disabled={stationIds.length === 0} runner={runner} submit={submit} onClose={onClose} testId="category-sheet">
      <StationSwitches
        stations={stations}
        chosen={chosen}
        onChange={setChosen}
        hint={category.items === 1 ? t('Portions already in the kitchen stay where they are.') : t('Sends all %lld dishes to these stations. Portions already in the kitchen stay where they are.', category.items)}
        testId="category-station"
      />
    </FormSheet>
  );
}

/** One dish: the stations that must each mark it ready, its recipe, and how it is sold. */
function DishSheet({ dish, menu, recipes, onClose, done }: { dish: MenuItem; menu: MenuCatalog; recipes: Loaded<RecipeList>; onClose: () => void; done: (ordersUpdated: unknown) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const { stations } = menu;
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(dish.stationIds));
  /** The recipe the dish has on the server. One written here is linked as it is published. */
  const [linked, setLinked] = useState({ id: dish.recipeId ?? '', name: dish.recipeName });
  const [recipeId, setRecipeId] = useState(linked.id);
  const [quantityKind, setQuantityKind] = useState(dish.quantityKind);
  const [writing, setWriting] = useState<{ recipe: Recipe | null } | null>(null);
  const [said, setSaid] = useState('');

  const known = recipes.data?.recipes;
  const published = (known ?? []).filter((r) => r.currentVersionId !== null).map((r) => ({ value: r.id, label: r.name }));
  const options = [{ value: '', label: t('No recipe · stock not tracked') }, ...published.sort((a, b) => a.label.localeCompare(b.label))];
  // Until the list has it, the choice names the recipe the dish has now.
  if (linked.id && !published.some((o) => o.value === linked.id)) options.push({ value: linked.id, label: linked.name ?? t('Current recipe') });
  const recipe = known?.find((r) => r.id === recipeId) ?? null;

  const submit = async () => {
    let updated: unknown;
    const ok = await runner.run('map', async () => {
      const payload = { menuItemId: dish.id, stationIds: inOrder(chosen, stations), quantityKind };
      // Left out, the server keeps the recipe the dish has.
      updated = (await owner.command('config.mapMenuItem', recipeId === linked.id ? payload : { ...payload, recipeId: recipeId || null })).result?.ordersUpdated;
    });
    if (ok) done(updated);
    return ok;
  };
  return (
    <>
      <FormSheet title={itemTitle(dish)} confirm={t('Save')} runner={runner} submit={submit} onClose={onClose} testId="menu-item-sheet">
        <StationSwitches stations={stations} chosen={chosen} onChange={setChosen} warns none={t('There are no stations yet. Add one at the end of the menu.')} testId="menu-station" />
        <div className="s-group">
          <Field label={t('Recipe')}>
            {/* Until the recipes are here, no recipe would be the only other choice. */}
            {(id, describedBy) => <Select id={id} describedBy={describedBy} value={recipeId} onChange={setRecipeId} options={options} disabled={!known} testId="menu-recipe" />}
          </Field>
          {recipes.error && (!known || recipeId) ? <Banner tone="warning" text={t('The recipes couldn’t be loaded, so this one stays as it is. %@', recipes.error)} action={t('Try again')} onAction={() => void recipes.reload()} testId="menu-recipes-error" /> : null}
          {/* One button in one place: it writes the recipe while there is none, and edits the chosen one after.
              A new version is written over the newest one: a recipe kept from before waits for the server's answer. */}
          {owner.can('recipes.manage') ? (
            <div>
              <ActionButton title={recipeId ? t('Edit recipe') : t('Write a recipe')} icon={recipeId ? 'pencil' : 'plus'} kind="plain" small disabled={recipeId !== '' && (!recipe || recipes.earlier || recipes.behind || recipes.error !== null)} onClick={() => setWriting({ recipe })} testId="menu-write-recipe" />
            </div>
          ) : null}
          <p className="sr-only" role="status" data-testid="menu-recipe-said">{said}</p>
        </div>
        <div className="s-group">
          <span className="s-label">{t('Sold')}</span>
          <Segments label={t('Sold')} value={quantityKind} onChange={setQuantityKind} options={[{ value: 'count', label: t('By the portion') }, { value: 'weighed', label: t('By weight') }]} testId="menu-sold" />
          <p className="o-note">{t('By weight: the weight on the ticket multiplies the recipe.')}</p>
        </div>
      </FormSheet>
      {/* Beside the sheet, not in it: a form in a form would send both. */}
      {writing ? (
        <RecipeEditor
          existing={writing.recipe}
          reread={recipes.reload}
          menuItem={writing.recipe ? null : dish}
          sharedWith={writing.recipe ? alsoUsing(menu, writing.recipe.id, dish) : []}
          onClose={() => setWriting(null)}
          done={(id, name) => {
            if (!writing.recipe && id) {
              setLinked({ id, name });
              setRecipeId(id);
            }
            setSaid(writing.recipe ? t('New version published. Open tickets keep the version they started with.') : t('Recipe published'));
          }}
        />
      ) : null}
    </>
  );
}

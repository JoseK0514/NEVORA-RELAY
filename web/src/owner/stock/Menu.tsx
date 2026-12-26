import { type ReactNode, useState } from 'react';
import { Badge, Banner, Icon, type IconName } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, type Loaded, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { useBackToSetup } from '../setup.ts';
import { Remark, Segments, Select, StationSwitches } from './parts.tsx';
import type { MenuCatalog, MenuCategory, MenuItem, RecipeList, Station } from './types.ts';
import { categoryStations, inOrder, itemStations, itemTitle, withOrders } from './words.ts';

const CATEGORIES_SHAPE: Part[] = [{ title: true, rows: 4, detail: 2, end: true }];
const MENU_SHAPE: Part[] = [{ rows: 6, detail: 2, end: true }];
function Nothing({ icon, title, children }: { icon: IconName; title: string; children: string }) {
  return (
    <Section>
      <Empty title={title} icon={icon}>
        {children}
      </Empty>
    </Section>
  );
}

/** The state of a row that opens a sheet, with the mark that says it opens. */
function Opens({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className="s-opens">
      {children}
      {on ? <Icon name="chevron" size={16} /> : null}
    </span>
  );
}

export const NoMenuItems = () => <Nothing icon="list" title="No menu items">Connect the POS and import its menu first.</Nothing>;

/** Links each POS menu item to a recipe and to the stations that must each mark it ready. */
export function MenuScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const back = useBackToSetup();
  const canEdit = owner.canAny(['config.manage', 'recipes.manage']);
  return (
    <Screen title="Menu and routing" back={back} load={load} waiting={MENU_SHAPE} runner={runner} testId="menu">
      {(menu) => (
        <>
          {menu.items.length === 0 ? (
            <NoMenuItems />
          ) : (
            <Section footer="An item with more than one station is ready only when every station has marked it ready.">
              {menu.items.map((item) => (
                <Row
                  key={item.id}
                  title={itemTitle(item)}
                  detail={
                    <>
                      <span className="s-line">{item.recipeName ? `Recipe: ${item.recipeName}` : 'No recipe · stock not tracked'}</span>
                      <span className="s-line">{itemStations(item, menu.stations)}</span>
                      {item.quantityKind === 'weighed' ? <span className="s-line small">Sold by weight</span> : null}
                    </>
                  }
                  // "Ready" means food at the pass everywhere else in Relay.
                  trailing={<Opens on={canEdit}>{item.ready ? <Badge text="Set up" tone="good" /> : <Badge text="Not set up" tone="warning" />}</Opens>}
                  onClick={canEdit ? () => setEditing(item) : undefined}
                  testId={`menu-${item.name}`}
                />
              ))}
            </Section>
          )}
          {editing ? <MenuItemSheet item={editing} stations={menu.stations} onClose={() => setEditing(null)} done={(updated) => runner.confirm(withOrders(`${editing.name} saved`, updated))} /> : null}
        </>
      )}
    </Screen>
  );
}

/** What the choice means, and why it cannot be made yet: a list that could not be read is not an empty one. */
function recipeHint(recipes: Loaded<RecipeList>, published: number, item: MenuItem): string {
  if (!recipes.data) return `${recipes.error ? '' : 'Loading the recipes. '}${item.recipeId ? 'The item keeps the recipe it has.' : 'The item stays without a recipe.'} You can change the rest now.`;
  if (published === 0) return 'There are no recipes yet. Without one, selling this item doesn’t reserve or use stock.';
  return 'Without a recipe, selling this item doesn’t reserve or use stock.';
}

function MenuItemSheet({ item, stations, onClose, done }: { item: MenuItem; stations: Station[]; onClose: () => void; done: (ordersUpdated: unknown) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const recipes = useLoad<RecipeList>('/recipes');
  const [recipeId, setRecipeId] = useState(item.recipeId ?? '');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(item.stationIds));
  const [quantityKind, setQuantityKind] = useState(item.quantityKind);
  const published = (recipes.data?.recipes ?? []).filter((r) => r.currentVersionId !== null).map((r) => ({ value: r.id, label: r.name }));
  const options = [{ value: '', label: 'None' }, ...published];
  // Until the list is here, the choice names the recipe the item has now, and cannot be changed.
  if (item.recipeId && !published.some((o) => o.value === item.recipeId)) options.push({ value: item.recipeId, label: item.recipeName ?? 'Recipe' });
  const submit = async () => {
    let updated: unknown;
    const ok = await runner.run('map', async () => {
      updated = (await owner.command('config.mapMenuItem', { menuItemId: item.id, recipeId: recipeId || null, stationIds: inOrder(chosen, stations), quantityKind })).result?.ordersUpdated;
    });
    if (ok) done(updated);
    return ok;
  };
  return (
    <FormSheet title={itemTitle(item)} confirm="Save" runner={runner} submit={submit} onClose={onClose} testId="menu-item-sheet">
      {recipes.error && !recipes.data ? <Banner tone="critical" text={`Couldn’t load the recipes. ${recipes.error}`} action="Try again" onAction={() => void recipes.reload()} testId="menu-recipes-error" /> : null}
      <Field label="Recipe" hint={recipeHint(recipes, published.length, item)}>
        {(id, describedBy) => <Select id={id} describedBy={describedBy} value={recipeId} onChange={setRecipeId} options={options} disabled={!recipes.data} testId="menu-recipe" />}
      </Field>
      <StationSwitches stations={stations} chosen={chosen} onChange={setChosen} testId="menu-station" />
      <div className="s-group">
        <span className="s-label">Sold</span>
        <Segments label="Sold" value={quantityKind} onChange={setQuantityKind} options={[{ value: 'count', label: 'By the portion' }, { value: 'weighed', label: 'By weight' }]} testId="menu-sold" />
        <p className="o-note">By weight: the ticket’s quantity multiplies the recipe, and the item is prepared as one piece.</p>
      </div>
    </FormSheet>
  );
}

/** Sends each menu category to its stations in one step, instead of item by item. */
export function CategoriesScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [editing, setEditing] = useState<MenuCategory | null>(null);
  const back = useBackToSetup();
  const canEdit = owner.canAny(['config.manage', 'recipes.manage']);
  return (
    <Screen title="Send the menu to stations" back={back} load={load} waiting={CATEGORIES_SHAPE} runner={runner} testId="categories">
      {(menu) => {
        if (menu.items.length === 0) return <NoMenuItems />;
        if (menu.stations.length === 0) return <Nothing icon="grid" title="No stations yet">Choose your stations first, then come back to send the menu to them.</Nothing>;
        return (
          <>
            <Section title="Categories from your POS" footer="Every item in a category goes to the stations you choose. An item with more than one station is ready only when each has marked it ready.">
              {menu.categories.map((category) => {
                const all = category.routed === category.items;
                return (
                  <Row
                    key={category.name ?? ''}
                    title={category.name ?? 'No category'}
                    detail={
                      <>
                        <span className="s-line">{category.items === 1 ? '1 item' : `${category.items} items`}</span>
                        <span className={all ? 's-line' : 's-line tone-warning'}>{categoryStations(category, menu.stations)}</span>
                      </>
                    }
                    trailing={<Opens on={canEdit}>{all ? <span className="tone-good"><Icon name="done" size={22} /></span> : <span className="tone-warning"><Icon name="routing" size={20} /></span>}</Opens>}
                    onClick={canEdit ? () => setEditing(category) : undefined}
                    testId={`category-${category.name ?? 'none'}`}
                  />
                );
              })}
            </Section>
            <Section footer="For an item that goes somewhere different from the rest of its category.">
              <Row title="One item at a time" to="/setup/menu" testId="routing-by-item" />
            </Section>
            {editing ? (
              <CategorySheet category={editing} stations={menu.stations} onClose={() => setEditing(null)} done={(updated) => runner.confirm(withOrders(editing.items === 1 ? '1 item sent to its stations' : `${editing.items} items sent to their stations`, updated))} />
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

function CategorySheet({ category, stations, onClose, done }: { category: MenuCategory; stations: Station[]; onClose: () => void; done: (ordersUpdated: unknown) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(category.stationIds ?? []));
  const submit = async () => {
    let updated: unknown;
    const ok = await runner.run('route', async () => {
      updated = (await owner.command('config.routeCategory', { category: category.name, stationIds: inOrder(chosen, stations) })).result?.ordersUpdated;
    });
    if (ok) done(updated);
    return ok;
  };
  return (
    <FormSheet title={category.name ?? 'No category'} confirm="Save" disabled={inOrder(chosen, stations).length === 0} runner={runner} submit={submit} onClose={onClose} testId="category-sheet">
      {category.stationIds === null && category.routed > 0 ? <Remark icon="question" tone="warning">{categoryStations(category, stations)}</Remark> : null}
      <StationSwitches
        stations={stations}
        chosen={chosen}
        onChange={setChosen}
        hint={category.items === 1 ? 'The 1 item in this category goes to the stations switched on.' : `All ${category.items} items in this category go to the stations switched on. Portions already in the kitchen stay where they are; orders waiting for a station go now.`}
        testId="category-station"
      />
    </FormSheet>
  );
}

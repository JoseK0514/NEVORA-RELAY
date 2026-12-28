import { type ReactNode, useState } from 'react';
import { t } from '../../i18n.ts';
import { Badge, Banner, Icon, type IconName } from '../../ui/parts.tsx';
import { Empty, Field, FormSheet, type Loaded, Row, Screen, Section, useActions, useLoad, useOwner } from '../kit.tsx';
import type { Part } from '../skeleton.tsx';
import { useBackToSetup } from '../setup.ts';
import { Remark, Segments, Select, StationSwitches } from './parts.tsx';
import type { MenuCatalog, MenuCategory, MenuItem, RecipeList, Station } from './types.ts';
import { categoryStations, inOrder, itemStations, itemTitle, withOrders } from './words.ts';

const CATEGORIES_SHAPE: Part[] = [{ title: true, rows: 4, detail: 1, end: true }];
const MENU_SHAPE: Part[] = [{ rows: 6, detail: 1 }];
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

export const NoMenuItems = () => <Nothing icon="list" title={t('No menu items')}>{t('Connect the POS and import its menu first.')}</Nothing>;

/** Links each POS menu item to a recipe and to the stations that must each mark it ready. */
export function MenuScreen() {
  const owner = useOwner();
  const load = useLoad<MenuCatalog>('/menu');
  const runner = useActions();
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const back = useBackToSetup();
  const canEdit = owner.canAny(['config.manage', 'recipes.manage']);
  return (
    <Screen title={t('Menu and routing')} back={back} load={load} waiting={MENU_SHAPE} runner={runner} testId="menu">
      {(menu) => (
        <>
          {menu.items.length === 0 ? (
            <NoMenuItems />
          ) : (
            <Section>
              {menu.items.map((item) => (
                <Row
                  key={item.id}
                  title={itemTitle(item)}
                  detail={
                    <>
                      {/* A recipe with the name of its item says nothing new. */}
                      {item.recipeName === item.name ? null : <span className="s-line">{item.recipeName ? t('Recipe: %@', item.recipeName) : t('No recipe · stock not tracked')}</span>}
                      <span className="s-line">{itemStations(item, menu.stations)}</span>
                      {item.quantityKind === 'weighed' ? <span className="s-line small">{t('Sold by weight')}</span> : null}
                    </>
                  }
                  // Without a recipe a dish still works: only a missing station stops its tickets.
                  trailing={<Opens on={canEdit}>{item.stationIds.length > 0 ? null : <Badge text={t('No station')} tone="warning" />}</Opens>}
                  onClick={canEdit ? () => setEditing(item) : undefined}
                  testId={`menu-${item.name}`}
                />
              ))}
            </Section>
          )}
          {editing ? <MenuItemSheet item={editing} stations={menu.stations} onClose={() => setEditing(null)} done={(updated) => runner.confirm(withOrders(t('%@ saved', editing.name), updated))} /> : null}
        </>
      )}
    </Screen>
  );
}

/** What the choice means, and why it cannot be made yet: a list that could not be read is not an empty one. */
function recipeHint(recipes: Loaded<RecipeList>, published: number, item: MenuItem): string | undefined {
  if (!recipes.data) {
    const meanwhile = item.recipeId ? t('The item keeps the recipe it has. You can change the rest now.') : t('The item stays without a recipe. You can change the rest now.');
    return recipes.error ? meanwhile : `${t('Loading the recipes.')} ${meanwhile}`;
  }
  if (published === 0) return t('No recipes yet. Without one, Relay doesn’t track its stock.');
  return undefined;
}

function MenuItemSheet({ item, stations, onClose, done }: { item: MenuItem; stations: Station[]; onClose: () => void; done: (ordersUpdated: unknown) => void }) {
  const owner = useOwner();
  const runner = useActions();
  const recipes = useLoad<RecipeList>('/recipes');
  const [recipeId, setRecipeId] = useState(item.recipeId ?? '');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(item.stationIds));
  const [quantityKind, setQuantityKind] = useState(item.quantityKind);
  const published = (recipes.data?.recipes ?? []).filter((r) => r.currentVersionId !== null).map((r) => ({ value: r.id, label: r.name }));
  const options = [{ value: '', label: t('No recipe · stock not tracked') }, ...published];
  // Until the list is here, the choice names the recipe the item has now, and cannot be changed.
  if (item.recipeId && !published.some((o) => o.value === item.recipeId)) options.push({ value: item.recipeId, label: item.recipeName ?? t('Recipe') });
  const submit = async () => {
    let updated: unknown;
    const ok = await runner.run('map', async () => {
      updated = (await owner.command('config.mapMenuItem', { menuItemId: item.id, recipeId: recipeId || null, stationIds: inOrder(chosen, stations), quantityKind })).result?.ordersUpdated;
    });
    if (ok) done(updated);
    return ok;
  };
  return (
    <FormSheet title={itemTitle(item)} confirm={t('Save')} runner={runner} submit={submit} onClose={onClose} testId="menu-item-sheet">
      {recipes.error && !recipes.data ? <Banner tone="critical" text={`${t('Couldn’t load the recipes.')} ${recipes.error}`} action={t('Try again')} onAction={() => void recipes.reload()} testId="menu-recipes-error" /> : null}
      <Field label={t('Recipe')} hint={recipeHint(recipes, published.length, item)}>
        {(id, describedBy) => <Select id={id} describedBy={describedBy} value={recipeId} onChange={setRecipeId} options={options} disabled={!recipes.data} testId="menu-recipe" />}
      </Field>
      <StationSwitches stations={stations} chosen={chosen} onChange={setChosen} warns testId="menu-station" />
      <div className="s-group">
        <span className="s-label">{t('Sold')}</span>
        <Segments label={t('Sold')} value={quantityKind} onChange={setQuantityKind} options={[{ value: 'count', label: t('By the portion') }, { value: 'weighed', label: t('By weight') }]} testId="menu-sold" />
        <p className="o-note">{t('By weight: the weight on the ticket multiplies the recipe.')}</p>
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
    <Screen title={t('Send the menu to stations')} back={back} load={load} waiting={CATEGORIES_SHAPE} runner={runner} testId="categories">
      {(menu) => {
        if (menu.items.length === 0) return <NoMenuItems />;
        if (menu.stations.length === 0)
          return (
            <>
              <Nothing icon="grid" title={t('No stations yet')}>{t('Choose your stations first, then come back to send the menu to them.')}</Nothing>
              <Section>
                <Row title={t('Stations')} to="/setup/stations" testId="categories-stations" />
              </Section>
            </>
          );
        return (
          <>
            <Section title={t('Categories from your POS')} footer={t('An item with several stations is ready when all of them are.')}>
              {menu.categories.map((category) => {
                const all = category.routed === category.items;
                return (
                  <Row
                    key={category.name ?? ''}
                    title={category.name ?? t('No category')}
                    detail={
                      <>
                        {category.items === 1 ? t('1 item') : t('%lld items', category.items)}
                        {all ? ` · ${categoryStations(category, menu.stations)}` : <span className="s-line tone-warning">{categoryStations(category, menu.stations)}</span>}
                      </>
                    }
                    trailing={<Opens on={canEdit}>{all ? null : <span className="tone-warning"><Icon name="routing" size={20} /></span>}</Opens>}
                    onClick={canEdit ? () => setEditing(category) : undefined}
                    testId={`category-${category.name ?? 'none'}`}
                  />
                );
              })}
            </Section>
            <Section>
              <Row title={t('One item at a time')} to="/setup/menu" testId="routing-by-item" />
            </Section>
            {editing ? (
              <CategorySheet category={editing} stations={menu.stations} onClose={() => setEditing(null)} done={(updated) => runner.confirm(withOrders(editing.items === 1 ? t('1 item sent to its stations') : t('%lld items sent to their stations', editing.items), updated))} />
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
    <FormSheet title={category.name ?? t('No category')} confirm={t('Save')} disabled={inOrder(chosen, stations).length === 0} runner={runner} submit={submit} onClose={onClose} testId="category-sheet">
      {category.stationIds === null && category.routed > 0 ? <Remark icon="question" tone="warning">{categoryStations(category, stations)}</Remark> : null}
      <StationSwitches
        stations={stations}
        chosen={chosen}
        onChange={setChosen}
        hint={category.items === 1 ? t('The 1 item in this category goes to the stations switched on.') : t('Sends all %lld items to these stations. Portions already in the kitchen stay where they are.', category.items)}
        testId="category-station"
      />
    </FormSheet>
  );
}

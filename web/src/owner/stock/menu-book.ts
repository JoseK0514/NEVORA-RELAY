// The menu as one page shows it: every dish under its category, with the stations it goes to and
// what its recipe uses. The same rules as ios/Relay/Core/MenuBook.swift.
import { t } from '../../i18n.ts';
import type { MenuCatalog, MenuCategory, MenuItem, Recipe, Station } from './types.ts';
import { itemTitle, plainly } from './words.ts';

/** Everything, or only the dishes that have no recipe yet. Written in the address. */
export type Show = 'all' | 'without-recipe';

export interface Chapter {
  category: MenuCategory;
  dishes: MenuItem[];
}

/** What still needs a station: a whole category while none of its dishes has one, else the dish. */
export type Waiting = { category: MenuCategory; dish: null } | { category: null; dish: MenuItem };

export const chapters = (menu: MenuCatalog): Chapter[] => menu.categories.map((category) => ({ category, dishes: menu.items.filter((dish) => dish.category === category.name) }));

export function waiting(menu: MenuCatalog): Waiting[] {
  return chapters(menu).flatMap(({ category, dishes }): Waiting[] => {
    const without = dishes.filter((dish) => dish.stationIds.length === 0);
    if (dishes.length > 1 && without.length === dishes.length) return [{ category, dish: null }];
    return without.map((dish) => ({ category: null, dish }));
  });
}

/** The dishes that match what was typed, by their name, their variation or their category. */
export function found(menu: MenuCatalog, search: string, show: Show): Chapter[] {
  const words = plainly(search);
  const says = (text: string | null) => text !== null && plainly(text).includes(words);
  return chapters(menu)
    .map(({ category, dishes }) => ({ category, dishes: dishes.filter((dish) => (show === 'all' || dish.recipeId === null) && (says(category.name) || says(itemTitle(dish)))) }))
    .filter(({ dishes }) => dishes.length > 0);
}

/** What one portion uses, by name. While its ingredients are not known here, the recipe's own name, unless that says the dish again. Null without a recipe. */
export function uses(dish: MenuItem, recipes: Recipe[] | null): string | null {
  if (dish.recipeId === null) return null;
  const names = recipes?.find((recipe) => recipe.id === dish.recipeId)?.components.map((c) => c.ingredient) ?? [];
  if (names.length > 0) return names.join(' · ');
  return dish.recipeName === dish.name ? t('Tracks stock') : (dish.recipeName ?? t('Current recipe'));
}

/** The other dishes this recipe is for: a change to it is a change for them too. */
export const alsoUsing = (menu: MenuCatalog, recipeId: string, besides: MenuItem): string[] => menu.items.filter((dish) => dish.recipeId === recipeId && dish.id !== besides.id).map(itemTitle);

/** Where something goes, by the names of the stations: "Grill + Assembly". */
export const stationNames = (ids: readonly string[], stations: Station[]): string => ids.flatMap((id) => stations.find((s) => s.id === id)?.label ?? []).join(' + ');

/** The stations every dish of a category goes to. Null when they differ, or while there are none. */
export const shared = ({ stationIds }: MenuCategory, stations: Station[]): string | null => (stationIds && stationIds.length > 0 ? stationNames(stationIds, stations) : null);

export const categoryName = ({ name }: MenuCategory): string => name ?? t('No category');

export function coverage(menu: MenuCatalog): string {
  const tracked = menu.items.filter((dish) => dish.recipeId !== null).length;
  return tracked === 1 ? t('1 of %lld dishes tracks stock', menu.items.length) : t('%lld of %lld dishes track stock', tracked, menu.items.length);
}

export const dishes = (count: number): string => (count === 1 ? t('1 dish') : t('%lld dishes', count));

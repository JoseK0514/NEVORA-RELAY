// The menu on one page: the same rules as ios/RelayTests/MenuBookTests.swift, and where the old addresses lead.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addressNow, tabAfter, tabOf } from '../src/owner/match.ts';
import { alsoUsing, categoryName, coverage, dishes, found, shared, stationNames, uses, waiting } from '../src/owner/stock/menu-book.ts';
import type { MenuCatalog, MenuItem, RecipeList } from '../src/owner/stock/types.ts';

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8'));
const recorded = fixture<MenuCatalog>('menu');
const { recipes } = fixture<RecipeList>('recipes');

const dish = (name: string, category: string | null, stationIds: string[] = [], more: Partial<MenuItem> = {}): MenuItem => ({ id: name, name, variationName: null, quantityKind: 'count', recipeId: null, recipeName: null, stationIds, ready: false, category, ...more });
const menuOf = (...items: MenuItem[]): MenuCatalog => ({
  items,
  modifiers: [],
  stations: [{ id: 'grill', label: 'Grill' }, { id: 'fry', label: 'Fryer' }],
  categories: [...new Set(items.map((i) => i.category))].map((name) => {
    const inIt = items.filter((i) => i.category === name);
    return { name, items: inIt.length, routed: inIt.filter((i) => i.stationIds.length > 0).length, stationIds: new Set(inIt.map((i) => i.stationIds.join())).size === 1 ? (inIt[0]?.stationIds ?? null) : null };
  }),
});
const names = (list: ReturnType<typeof found>) => list.map(({ category, dishes: d }) => [category.name, d.map((i) => i.name)]);

test('every dish is under its category, once', () => {
  assert.equal(found(recorded, '', 'all').flatMap((c) => c.dishes).length, recorded.items.length);
  assert.deepEqual(recorded.categories.map((c) => [categoryName(c), shared(c, recorded.stations)]), [['Drinks', 'Grill'], ['Mains', null], ['Sides', 'Grill'], ['No category', 'Grill']]);
  const burger = recorded.items.find((i) => i.name === 'Burger');
  assert.equal(stationNames(burger?.stationIds ?? [], recorded.stations), 'Grill + Assembly');
});

test('a whole category waits as one while none of its dishes has a station', () => {
  const menu = menuOf(dish('Burger', 'Mains'), dish('Melt', 'Mains'), dish('Cola', 'Drinks'), dish('Fries', 'Sides', ['fry']), dish('Rings', 'Sides'));
  assert.deepEqual(waiting(menu).map((w) => w.category?.name ?? w.dish?.name), ['Mains', 'Cola', 'Rings'], 'one dish alone is a dish');
  assert.deepEqual(waiting(menuOf(dish('Fries', 'Sides', ['fry']))), []);
});

test('stations are named for a category only when all its dishes go there', () => {
  const menu = menuOf(dish('Burger', 'Mains', ['grill', 'fry']), dish('Fries', 'Sides'));
  assert.deepEqual(menu.categories.map((c) => shared(c, menu.stations)), ['Grill + Fryer', null]);
});

test('a dish is found by its name, its size or its category, without accents', () => {
  const menu = menuOf(dish('Jalapeño burger', 'Mains', [], { variationName: 'Large' }), dish('Melt', 'Mains', [], { recipeId: 'r1' }), dish('Cola', null));
  assert.deepEqual(names(found(menu, 'jalapeno', 'all')), [['Mains', ['Jalapeño burger']]]);
  assert.deepEqual(names(found(menu, ' LARGE ', 'all')), [['Mains', ['Jalapeño burger']]]);
  assert.deepEqual(names(found(menu, 'mains', 'all')), [['Mains', ['Jalapeño burger', 'Melt']]]);
  assert.deepEqual(names(found(menu, 'mains', 'without-recipe')), [['Mains', ['Jalapeño burger']]]);
  assert.deepEqual(names(found(menu, '', 'without-recipe')), [['Mains', ['Jalapeño burger']], [null, ['Cola']]]);
  assert.deepEqual(found(menu, 'pizza', 'all'), []);
});

test('a dish says what it uses, by the names of the ingredients', () => {
  const burger = recorded.items.find((i) => i.recipeId === recipes[0]?.id);
  assert.ok(burger);
  assert.equal(uses(burger, recipes), recipes[0]?.components.map((c) => c.ingredient).join(' · '));
  assert.equal(uses({ ...burger, recipeName: 'House patty' }, null), 'House patty', 'the name of its recipe while the ingredients are not known');
  assert.equal(uses({ ...burger, recipeName: 'Burger' }, null), 'Tracks stock', 'and not the name of the dish twice');
  assert.equal(uses({ ...burger, recipeName: null }, []), 'Current recipe');
  assert.equal(uses(dish('Cola', null), recipes), null);
});

test('a shared recipe names the other dishes it is for', () => {
  const small = dish('Burger', 'Mains', [], { id: 'a', recipeId: 'r1', variationName: 'Small' });
  const menu = menuOf(small, dish('Burger', 'Mains', [], { id: 'b', recipeId: 'r1', variationName: 'Large' }), dish('Cola', null, [], { recipeId: 'r2' }));
  assert.deepEqual(alsoUsing(menu, 'r1', small), ['Burger (Large)']);
  assert.deepEqual(alsoUsing(menu, 'r2', menu.items[2] as MenuItem), []);
});

test('how much of the menu tracks stock, and how many dishes there are', () => {
  assert.equal(coverage(menuOf(dish('Burger', null, [], { recipeId: 'r1' }), dish('Cola', null))), '1 of 2 dishes tracks stock');
  assert.equal(coverage(menuOf(dish('Burger', null), dish('Cola', null))), '0 of 2 dishes track stock');
  assert.deepEqual([1, 3].map(dishes), ['1 dish', '3 dishes']);
});

test('old addresses lead to the menu', () => {
  assert.equal(addressNow('/setup/menu'), '/menu');
  assert.equal(addressNow('/setup/categories/'), '/menu');
  assert.equal(addressNow('/setup/menu?q=burger'), '/menu?q=burger');
  assert.equal(addressNow('/setup/recipes'), '/menu?show=without-recipe');
  assert.equal(addressNow('/setup/recipes?q=x'), '/menu?show=without-recipe');
  for (const same of ['/', '/menu?show=without-recipe', '/setup/stations', '/recipes', '/setup/menu/x']) assert.equal(addressNow(same), same);
});

test('the menu and its recipes belong to Setup, and a recipe stays in the tab it was opened from', () => {
  for (const path of ['/menu', '/recipes', '/recipes/8f']) assert.equal(tabOf(path), '/setup', path);
  assert.equal(tabAfter('/recipes/8f', '/inventory'), '/inventory', 'from an ingredient');
  assert.equal(tabAfter('/recipes', '/inventory'), '/inventory', 'for somebody who may not see the menu');
  assert.equal(tabAfter('/recipes', null), '/setup');
  assert.equal(tabAfter('/recipesx', '/inventory'), null);
});

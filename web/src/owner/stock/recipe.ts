// A recipe while it is being written: the draft, whether it can be published, and what is sent.
import { t } from '../../i18n.ts';
import { inputText, magnitude, parseInput, sign } from '../quantity.ts';
import type { InventoryIngredient, MenuItem, Recipe } from './types.ts';

export interface ComponentDraft {
  key: number;
  ingredientId: string;
  quantity: string;
  unit: string;
}

export type RuleEffect = 'unset' | 'none' | 'add' | 'remove';

export interface RuleDraft {
  effect: RuleEffect;
  ingredientId: string;
  quantity: string;
  /** Left out, the amount is in the ingredient's own unit. */
  unit?: string;
}

export interface RecipeDraft {
  name: string;
  components: ComponentDraft[];
  /** By the POS's identifier for the modifier. */
  rules: Record<string, RuleDraft>;
}

export const NO_RULE: RuleDraft = { effect: 'unset', ingredientId: '', quantity: '' };

type Known = Pick<InventoryIngredient, 'id' | 'baseUnit'>[];

let lastKey = 0;
export const emptyComponent = (): ComponentDraft => ({ key: ++lastKey, ingredientId: '', quantity: '', unit: '' });

/** A new recipe starts with one empty line; a new version starts from the current one. */
export function draftOf(existing: Recipe | null, menuItem: Pick<MenuItem, 'name'> | null, locale?: string): RecipeDraft {
  if (!existing) return { name: menuItem?.name ?? '', components: [emptyComponent()], rules: {} };
  const rules: Record<string, RuleDraft> = {};
  for (const rule of existing.modifierRules) {
    const direction = rule.effect === 'adjust' && rule.ingredientId ? sign(rule.deltaBaseQuantity) : null;
    rules[rule.externalModifierId] =
      direction === null
        ? { ...NO_RULE, effect: 'none' }
        : { effect: direction < 0 ? 'remove' : 'add', ingredientId: rule.ingredientId ?? '', quantity: inputText(magnitude(rule.deltaBaseQuantity ?? ''), locale) };
  }
  return {
    name: existing.name,
    components: existing.components.map((c) => ({ ...emptyComponent(), ingredientId: c.ingredientId, quantity: inputText(c.enteredQuantity, locale), unit: c.enteredUnit })),
    rules,
  };
}

const adjusts = (rule: RuleDraft) => rule.effect === 'add' || rule.effect === 'remove';
const unitOf = (ingredients: Known, id: string) => ingredients.find((i) => i.id === id)?.baseUnit;

export function publishable(draft: RecipeDraft, ingredients: Known, locale?: string): boolean {
  return (
    draft.name.trim() !== '' &&
    draft.components.length > 0 &&
    draft.components.every((c) => c.ingredientId !== '' && parseInput(c.quantity, locale) !== null) &&
    Object.values(draft.rules).every((r) => !adjusts(r) || (unitOf(ingredients, r.ingredientId) !== undefined && parseInput(r.quantity, locale) !== null))
  );
}

/** The payload of `config.publishRecipe`. Null when something in the draft cannot be written out. */
export function recipePayload(draft: RecipeDraft, ingredients: Known, recipeId: string | null, locale?: string): Record<string, unknown> | null {
  if (!publishable(draft, ingredients, locale)) return null;
  const modifierRules = Object.entries(draft.rules)
    .filter(([, rule]) => rule.effect !== 'unset')
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([externalModifierId, rule]) =>
      adjusts(rule)
        ? { externalModifierId, effect: 'adjust', ingredientId: rule.ingredientId, quantity: parseInput(rule.quantity, locale), unit: rule.unit || unitOf(ingredients, rule.ingredientId), direction: rule.effect }
        : { externalModifierId, effect: 'none' },
    );
  return {
    name: draft.name.trim(),
    ...(recipeId ? { recipeId } : {}),
    components: draft.components.map((c) => ({ ingredientId: c.ingredientId, quantity: parseInput(c.quantity, locale), unit: c.unit })),
    modifierRules,
  };
}

type Send = (type: string, payload: Record<string, unknown>) => Promise<{ result?: Record<string, unknown> }>;

/**
 * Publishes a recipe once and, when it is written for a menu item, links the two. If the link
 * fails, the next attempt goes back to the link: the same recipe is not published again, and one
 * that was edited in between becomes a new version of the recipe already there.
 */
export class RecipePublisher {
  private readonly send: Send;
  private readonly menuItemId: string | null;
  /** The recipe that was published, once it was. */
  recipeId: string | null;
  private published: string | null = null;

  constructor(send: Send, recipeId: string | null, menuItemId: string | null) {
    this.send = send;
    this.recipeId = recipeId;
    this.menuItemId = menuItemId;
  }

  async publish(draft: RecipeDraft, ingredients: Known, locale?: string): Promise<void> {
    const content = recipePayload(draft, ingredients, null, locale);
    if (!content) throw new Error(t('A modifier rule has no ingredient or amount. Check the Modifiers section, then publish again.'));
    const written = JSON.stringify(content);
    if (this.published !== written) {
      const receipt = await this.send('config.publishRecipe', { ...content, ...(this.recipeId ? { recipeId: this.recipeId } : {}) });
      const id = receipt.result?.recipeId;
      if (typeof id === 'string') this.recipeId = id;
      this.published = written;
    }
    if (this.menuItemId && this.recipeId) await this.send('config.mapMenuItem', { menuItemId: this.menuItemId, recipeId: this.recipeId });
  }
}

// What fixes a problem, so that a problem carries the button for it. Someone who may not do it
// reads who can, instead of a button that would be refused.
import { t } from '../../i18n.ts';
import { posSaid } from '../../names.ts';
import { amount, display } from '../quantity.ts';
import type { ExceptionItem } from './shapes.ts';
import { humanize, jobRunning, jobStateName } from './words.ts';

export type Fix =
  /** Choose the item's stations: the orders waiting for it go to the kitchen. */
  | { kind: 'route'; title: string }
  /** The item is new in the POS: bring the menu up to date first. */
  | { kind: 'menu'; title: string }
  /** Write the dish's recipe, or open the one it has. */
  | { kind: 'recipe'; title: string }
  | { kind: 'open'; title: string; to: string }
  | { kind: 'ask'; text: string };

export const mayRoute = ['config.manage', 'recipes.manage'];

/** The server lets whoever manages the POS or the setup refresh the menu; which connection to ask is read with one of the others. */
const mayRefreshMenu = (canAny: (permissions: string[]) => boolean): boolean => canAny(['pos.manage']) || (canAny(['config.manage']) && canAny(['diagnostics.view']));

/** Work for the POS that failed: an order update, or the check for missed tickets. */
export const isJob = (item: Pick<ExceptionItem, 'type' | 'sourceType'>): boolean => item.sourceType === 'job' || item.type === 'ORDER_INTAKE_FAILED' || item.type === 'RECONCILIATION_FAILED';

type JobItem = Pick<ExceptionItem, 'type' | 'sourceType' | 'sourceId' | 'jobState' | 'status' | 'resolution'>;

/** The work to try again. A closed notice still carries it: the update itself was never made. */
export const jobToRetry = (item: JobItem): string | null => (isJob(item) && item.jobState === 'needs_review' ? item.sourceId : null);

/** An earlier server wrote "reprocessed" when a retry was only queued, so that alone proves nothing. */
export const unconfirmed = (item: JobItem): boolean => isJob(item) && item.status !== 'open' && (item.resolution === 'reprocessed' || item.resolution === 'fixed') && item.jobState !== 'succeeded';

/** How a problem can be closed by hand, the first one chosen to begin with. What is still undone can’t be closed as fixed. */
export const outcomesOf = (item: Pick<ExceptionItem, 'type' | 'sourceType'>): string[] => (isJob(item) || item.type === 'UNROUTED_ITEM' ? ['accepted', 'dismissed'] : ['fixed', 'accepted', 'dismissed']);

/** `null`: there is nothing to press, only something to read and resolve. */
export function fixFor(item: Pick<ExceptionItem, 'type' | 'menuItemId' | 'recipeId' | 'orderId' | 'orderReference' | 'sourceId' | 'jobState'>, canAny: (permissions: string[]) => boolean): Fix | null {
  switch (item.type) {
    case 'UNROUTED_ITEM':
      if (item.menuItemId === null) return mayRefreshMenu(canAny) ? { kind: 'menu', title: t('Refresh the menu from the POS') } : { kind: 'ask', text: t('The owner or a manager can refresh the menu from the POS.') };
      return canAny(mayRoute) ? { kind: 'route', title: t('Choose its station') } : { kind: 'ask', text: t('The owner or a manager can choose its station.') };
    case 'MISSING_RECIPE':
    case 'UNMAPPED_MODIFIER':
      // What the dish has now decides, not what was missing when the problem was raised.
      return canAny(['recipes.manage']) ? { kind: 'recipe', title: item.recipeId ? t('Open its recipe') : t('Add its recipe') } : { kind: 'ask', text: t('The owner or a manager can change the recipe.') };
    case 'NEGATIVE_STOCK':
      if (!item.sourceId) return null;
      return canAny(['inventory.manage']) ? { kind: 'open', title: t('Count or add stock'), to: `/inventory/${item.sourceId}` } : { kind: 'ask', text: t('The owner or a manager can count the stock.') };
    case 'INCOMPLETE_STOCK_ESTIMATE':
      return canAny(['inventory.manage']) ? { kind: 'open', title: t('Count its ingredients'), to: '/inventory' } : { kind: 'ask', text: t('The owner or a manager can count the stock.') };
    case 'LATE_CHANGE_AFTER_HANDOFF':
      if (!canAny(['kitchen.resolve']) || !item.orderId) return { kind: 'ask', text: t('Someone at the pass or a manager can decide this on the order.') };
      return canAny(['orders.view']) ? { kind: 'open', title: t('Decide on the order'), to: `/orders/${item.orderId}` } : { kind: 'open', title: t('Decide in the kitchen'), to: '/kitchen' };
    case 'POS_CONNECTION_INVALID':
    case 'POS_CONNECTION_DEGRADED':
      return canAny(['pos.manage', 'diagnostics.view']) ? { kind: 'open', title: t('See what is wrong'), to: '/setup/pos' } : { kind: 'ask', text: t('The owner can check the POS connection.') };
    // Trying it again is its own button. The connection can be what made it fail.
    case 'ORDER_INTAKE_FAILED':
    case 'RECONCILIATION_FAILED':
      if (jobRunning(item.jobState)) return null;
      if (!canAny(['exceptions.manage'])) return { kind: 'ask', text: t('Ask a manager to try it again.') };
      return canAny(['pos.manage', 'diagnostics.view']) ? { kind: 'open', title: t('Open the POS connection'), to: '/setup/pos' } : null;
    default:
      return null;
  }
}

/** The server refuses to resolve a late change apart from its order, and a retry that is still on its way. */
export const resolvable = (item: JobItem): boolean => item.type !== 'LATE_CHANGE_AFTER_HANDOFF' && (!isJob(item) || jobToRetry(item) !== null);

export type UnitOf = (ingredient: string) => string | undefined;

const ABOUT_POS = ['POS_CONNECTION_INVALID', 'POS_CONNECTION_DEGRADED', 'ORDER_INTAKE_FAILED', 'RECONCILIATION_FAILED'];
/** "X is over-committed: reserved demand exceeds on-hand by 4.000000.", as the server says it in either language. */
const SHORT = [/^(.+) is over-committed: reserved demand exceeds on-hand by (\d+(?:\.\d+)?)\.$/, /^No alcanza (.+): las órdenes abiertas necesitan (\d+(?:\.\d+)?) más de lo que hay\.$/];

/** The server's own sentence in plain words: nothing of the inside of a POS, and amounts as the app writes them. `unitOf` gives an ingredient's unit, where it is known. */
export function plainSummary({ type, summary }: Pick<ExceptionItem, 'type' | 'summary'>, unitOf?: UnitOf): string {
  if (ABOUT_POS.includes(type)) return posSaid(summary);
  if (type !== 'NEGATIVE_STOCK') return summary;
  const [, name, missing] = SHORT.map((form) => form.exec(summary)).find(Boolean) ?? [];
  if (!name || !missing) return summary.replace(/-?\d+\.\d{6}(?!\d)/g, (exact) => amount(exact));
  // "4 each more" is not how anyone says it.
  const unit = unitOf?.(name);
  const size = unit && unit !== 'each' ? display(missing, unit) : amount(missing);
  return t('Open orders need %@ more %@ than you have.', size, name);
}

/** The server's sentence, except where it still describes the long way round. */
export function problemText(item: JobItem & Pick<ExceptionItem, 'menuItemId' | 'orderReference' | 'summary'>, unitOf?: UnitOf): string {
  if (isJob(item)) {
    if (unconfirmed(item)) return jobStateName(item.jobState);
    if (item.status !== 'open') return item.resolution === 'reprocessed' ? jobStateName('succeeded') : t('The notice was closed without confirming the update.');
    if (jobRunning(item.jobState)) return t('The server hasn’t confirmed the update yet. Check the kitchen before making another ticket.');
  }
  if (item.type !== 'UNROUTED_ITEM' || item.status !== 'open') return plainSummary(item, unitOf);
  const order = item.orderReference ? t('Order #%@', item.orderReference) : t('The order');
  return item.menuItemId === null
    ? t('%@ has an item that is new in the POS. Refresh the menu, then choose its station.', order)
    : t('%@ waits for it. Choose where it is made, and every order waiting for it goes to the kitchen.', order);
}

/** What is wrong, in a few words, with the dish named when the server names it. */
export function problemTitle({ type, status, itemName, menuItemId }: Pick<ExceptionItem, 'type' | 'status' | 'itemName' | 'menuItemId'>): string {
  switch (type) {
    case 'ORDER_INTAKE_FAILED':
      return t('POS order update');
    case 'RECONCILIATION_FAILED':
      return t('Check for missed tickets');
    case 'UNROUTED_ITEM':
      if (menuItemId === null && status === 'open') return itemName ? t('%@ is not in the menu yet', itemName) : t('Item not in the menu yet');
      return itemName ? t('%@ has no station', itemName) : t('Item without a station');
    case 'MISSING_RECIPE':
      return itemName ? t('%@ has no recipe', itemName) : t('Dish without a recipe');
    case 'UNMAPPED_MODIFIER':
      return itemName ? t('%@ has a modifier its recipe doesn’t cover', itemName) : t('Modifier not in the recipe');
    case 'NEGATIVE_STOCK':
      return t('Stock doesn’t add up');
    case 'INCOMPLETE_STOCK_ESTIMATE':
      return itemName ? t('Stock wasn’t fully counted for %@', itemName) : t('Stock use is incomplete');
    case 'AMBIGUOUS_REVISION':
      return t('Two versions of one order');
    case 'LATE_CHANGE_AFTER_HANDOFF':
      return t('Order changed after handoff');
    case 'POS_CONNECTION_INVALID':
    case 'POS_CONNECTION_DEGRADED':
      return t('The POS connection needs a look');
    default:
      return humanize(type.toLowerCase());
  }
}

/** What came of choosing the stations. */
export const ordersSentText = (itemName: string, sent: number): string =>
  sent === 0
    ? t('Stations saved for %@. No order was waiting.', itemName)
    : sent === 1
      ? t('%@: 1 waiting order sent to the kitchen', itemName)
      : t('%@: %lld waiting orders sent to the kitchen', itemName, sent);

// What fixes a problem, so that a problem carries the button for it. Someone who may not do it
// reads who can, instead of a button that would be refused.
import { t } from '../../i18n.ts';
import type { ExceptionItem } from './shapes.ts';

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

/** `null`: there is nothing to press, only something to read and resolve. */
export function fixFor(item: Pick<ExceptionItem, 'type' | 'menuItemId' | 'recipeId' | 'orderId' | 'orderReference' | 'sourceId'>, canAny: (permissions: string[]) => boolean): Fix | null {
  switch (item.type) {
    case 'UNROUTED_ITEM':
      if (item.menuItemId === null) return mayRefreshMenu(canAny) ? { kind: 'menu', title: t('Update the menu') } : { kind: 'ask', text: t('Ask an owner or manager to update the menu. Then its station can be chosen.') };
      return canAny(mayRoute) ? { kind: 'route', title: t('Choose stations') } : { kind: 'ask', text: t('The owner or a manager can choose its station.') };
    case 'MISSING_RECIPE':
      return canAny(['recipes.manage']) ? { kind: 'recipe', title: item.recipeId ? t('Open the recipe') : t('Add the recipe') } : { kind: 'ask', text: t('The owner or a manager can change the recipe.') };
    case 'UNMAPPED_MODIFIER':
      return canAny(['recipes.manage']) ? { kind: 'recipe', title: t('Open the recipe') } : { kind: 'ask', text: t('An owner or manager can decide what the modifier uses, in the recipe.') };
    case 'NEGATIVE_STOCK':
      return item.sourceId && canAny(['inventory.view']) ? { kind: 'open', title: t('Count or receive it'), to: `/inventory/${item.sourceId}` } : { kind: 'ask', text: t('An owner or manager can count it or receive more.') };
    case 'INCOMPLETE_STOCK_ESTIMATE':
      return canAny(['inventory.view']) ? { kind: 'open', title: t('Go to Inventory'), to: '/inventory' } : { kind: 'ask', text: t('The owner or a manager can count the stock.') };
    case 'LATE_CHANGE_AFTER_HANDOFF':
      if (!canAny(['kitchen.resolve']) || !item.orderId) return { kind: 'ask', text: t('Someone at the pass or a manager can decide this on the order.') };
      return canAny(['orders.view']) ? { kind: 'open', title: t('Decide on the order'), to: `/orders/${item.orderId}` } : { kind: 'open', title: t('Decide in the kitchen'), to: '/kitchen' };
    case 'POS_CONNECTION_INVALID':
    case 'POS_CONNECTION_DEGRADED':
    case 'ORDER_INTAKE_FAILED':
    case 'RECONCILIATION_FAILED':
      return canAny(['pos.manage', 'diagnostics.view']) ? { kind: 'open', title: t('Open the POS connection'), to: '/setup/pos' } : { kind: 'ask', text: t('The owner can check the POS connection.') };
    default:
      return null;
  }
}

/** The server refuses to resolve this one apart from its order. */
export const resolvable = (item: Pick<ExceptionItem, 'type'>): boolean => item.type !== 'LATE_CHANGE_AFTER_HANDOFF';

/** The server's sentence, except where it still describes the long way round. */
export function problemText(item: Pick<ExceptionItem, 'type' | 'itemName' | 'menuItemId' | 'orderReference' | 'summary' | 'status'>): string {
  if (item.type !== 'UNROUTED_ITEM' || !item.itemName || item.status !== 'open') return item.summary;
  const { itemName, orderReference } = item;
  if (item.menuItemId === null)
    return orderReference
      ? t('%@ on order #%@ is new in the POS and not in the menu here yet. The kitchen has not received it.', itemName, orderReference)
      : t('%@ on the order is new in the POS and not in the menu here yet. The kitchen has not received it.', itemName);
  return orderReference
    ? t('%@ on order #%@ has no station. The kitchen has not received it.', itemName, orderReference)
    : t('%@ on the order has no station. The kitchen has not received it.', itemName);
}

/** What came of choosing the stations. */
export const ordersSentText = (itemName: string, sent: number): string =>
  sent === 0
    ? t('Stations saved for %@. No order was waiting.', itemName)
    : sent === 1
      ? t('%@: 1 waiting order sent to the kitchen', itemName)
      : t('%@: %lld waiting orders sent to the kitchen', itemName, sent);

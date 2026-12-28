// What needs the owner now, most urgent first: each thing with what pressing it does. The same order
// and words as the iPhone app (ios/Relay/Features/Manager/TodayScreen.swift, ios/Relay/Core/NeedsYou.swift).
import { t } from '../../i18n.ts';
import type { IconName, Tone } from '../../ui/parts.tsx';
import { type Fix, fixFor, problemTitle } from './problems.ts';
import type { ExceptionItem, SetupProgress, Today } from './shapes.ts';
import { stepsDone } from './steps.ts';

export const mayReview = ['exceptions.manage', 'expedite.view', 'diagnostics.view'];
export const mayLeadSetup = ['config.manage', 'business.manage'];
export const maySeePos = ['pos.manage', 'diagnostics.view'];
export const mayReadNow = ['orders.view', 'kitchen.view'];
export const mayUseKitchen = ['kitchen.view', 'expedite.view', 'kitchen.work'];

export const recoveryText = (): string => t('This location is being recovered. Review open orders and stock.');

/** The most problems that are rows of their own, before the rest wait behind "See all". */
const PROBLEM_ROWS = 3;

/** What keeps a ticket from being cooked. */
const HOLDS_A_TICKET = new Set(['ORDER_INTAKE_FAILED', 'RECONCILIATION_FAILED', 'UNROUTED_ITEM', 'AMBIGUOUS_REVISION']);

/** What keeps a ticket from being cooked comes before what is about stock. Otherwise as the server sends them, the newest first. */
export const urgentFirst = <P extends Pick<ExceptionItem, 'type'>>(problems: readonly P[]): P[] => [...problems.filter((item) => HOLDS_A_TICKET.has(item.type)), ...problems.filter((item) => !HOLDS_A_TICKET.has(item.type))];

export interface Need {
  key: 'recovery' | 'setup' | 'late' | 'old' | 'decisions' | 'pos' | 'problems' | 'problem' | 'stock';
  /** What it is. */
  text: string;
  /** What pressing it does. Without one it is somebody else's to handle. */
  action?: string;
  tone: Tone;
  icon: IconName;
  /** Where it is handled, for someone who may open it. */
  to?: string;
  /** What that screen is called, when it is named after what this is about. */
  named?: string;
  /** The open problem it is, and what fixes it here. */
  problem?: ExceptionItem;
  fix?: Extract<Fix, { kind: 'route' | 'menu' | 'recipe' }>;
}

export interface Known {
  today: Pick<Today, 'attention' | 'oldTickets' | 'low' | 'numbers'>;
  /** What is left to set up; null for someone who does not set up, and in the practice kitchen. */
  setup: SetupProgress | null;
  /** The open problems; null for someone who may not see them, or while they could not be read. */
  problems: readonly ExceptionItem[] | null;
  demo: boolean;
  canAny: (permissions: string[]) => boolean;
}

/** How many problems have a row of their own beside `others`: five rows in all, so the numbers below stay in sight. */
export const problemRows = (others: number): number => Math.min(PROBLEM_ROWS, Math.max(1, 5 - others));

export function needsYou({ today, setup, problems, demo, canAny }: Known): Need[] {
  const { inRecovery, lateNow, oldTickets, needsDecision, openExceptions, pos } = today.attention;
  const needs: Need[] = [];
  const unfinished = setup !== null && !setup.complete ? setup : null;
  const settingUp = unfinished !== null && !unfinished.kitchenLive;
  // Before the kitchen is live, setting it up comes before anything it would report. After that, what is left is stock.
  const left: Need[] = unfinished ? [{ key: 'setup', text: settingUp ? t('Finish setting up the kitchen') : t('The kitchen is live. Next: stock'), action: stepsDone(unfinished), tone: 'neutral', icon: 'checklist', to: '/setup/checklist' }] : [];
  if (settingUp) needs.push(...left);
  if (inRecovery) needs.push({ key: 'recovery', text: recoveryText(), action: t('Review them'), tone: 'critical', icon: 'firstAid', to: '/setup/recovery' });
  if (lateNow > 0) needs.push({ key: 'late', text: lateNow === 1 ? t('1 order is late right now') : t('%lld orders are late right now', lateNow), action: lateNow === 1 ? t('See it') : t('See them'), tone: 'warning', icon: 'clock', to: '/today/late' });
  if (oldTickets > 0) needs.push({ key: 'old', text: oldTickets === 1 ? t('1 ticket is still open from an earlier day') : t('%lld tickets are still open from an earlier day', oldTickets), action: oldTickets === 1 ? t('See it') : t('See them'), tone: 'warning', icon: 'hourglass', to: '/today/old' });
  if (needsDecision > 0) needs.push({ key: 'decisions', text: needsDecision === 1 ? t('1 order needs a decision') : t('%lld orders need a decision', needsDecision), tone: 'warning', icon: 'pencil', ...(canAny(mayUseKitchen) ? { to: '/kitchen', action: t('Open the kitchen') } : {}) });
  const posNeed = demo ? null : posRow(pos, settingUp, canAny(maySeePos));
  if (posNeed) needs.push(posNeed);
  const stock = stockNeed(today, problems ?? []);
  if (problems === null) {
    // How many there are is known even while the list could not be read.
    if (openExceptions > 0 && canAny(mayReview)) needs.push({ key: 'problems', text: openExceptions === 1 ? t('1 problem to review') : t('%lld problems to review', openExceptions), action: openExceptions === 1 ? t('See it') : t('See them'), tone: 'warning', icon: 'alertCircle', to: '/setup/problems' });
  } else {
    // The row of the POS above already says what a problem about its connection says.
    const own = urgentFirst(posNeed ? problems.filter((item) => !item.type.startsWith('POS_CONNECTION_')) : problems);
    const rows = problemRows(needs.length + (stock ? 1 : 0) + (settingUp ? 0 : left.length));
    needs.push(...own.slice(0, rows).map((item) => problemRow(item, canAny)));
    // Always there: a problem can also be closed without its fix, and that is done in the list.
    if (problems.length > 0) needs.push({ key: 'problems', text: problems.length > rows ? t('See all %lld problems', problems.length) : t('See details or close a problem'), tone: 'neutral', icon: 'alertCircle', to: '/setup/problems' });
  }
  if (stock) needs.push(stockRow(stock, canAny));
  if (!settingUp) needs.push(...left);
  return needs;
}

function posRow(pos: Today['attention']['pos'], settingUp: boolean, opens: boolean): Need | null {
  const off = pos === null || pos.status === 'disconnected';
  // While the kitchen is being set up, connecting the POS is one of its steps and not an alarm.
  if (off ? settingUp : pos.status !== 'degraded') return null;
  return {
    key: 'pos',
    text: off ? t('POS not connected') : t('The POS connection needs a look'),
    tone: off ? 'critical' : 'warning',
    icon: off ? 'unplugged' : 'alert',
    ...(opens ? { to: '/setup/pos', action: off ? t('Connect it') : t('See what is wrong') } : {}),
  };
}

/** A problem with what puts it right. One without that opens in the list, where it says what happened and can be closed. */
function problemRow(item: ExceptionItem, canAny: Known['canAny']): Need {
  const row = { key: 'problem', text: problemTitle(item), tone: 'warning', icon: 'alertCircle', problem: item } as const;
  const fix = fixFor(item, canAny);
  if (fix?.kind === 'open') return { ...row, action: fix.title, to: fix.to };
  if (fix && fix.kind !== 'ask') return { ...row, action: fix.title, fix };
  return { ...row, action: t('See what happened'), to: '/setup/problems' };
}

export interface StockNeed {
  text: string;
  belowZero: boolean;
  /** Set when it is about one ingredient, which then opens by itself. */
  ingredient: { id: string; name: string } | null;
}

/** What Today says about stock: one row, whatever the number of ingredients. `problems` are rows already, so an ingredient below zero is not said twice. */
export function stockNeed(today: Pick<Today, 'low' | 'numbers'>, problems: readonly Pick<ExceptionItem, 'type' | 'sourceType' | 'sourceId'>[]): StockNeed | null {
  const many = (count: number) => (count === 1 ? t('1 ingredient is running low') : t('%lld ingredients are running low', count));
  // Someone who may not see the stock list still reads that there is something.
  if (today.low.length === 0) return today.numbers.runningLow > 0 ? { text: many(today.numbers.runningLow), belowZero: false, ingredient: null } : null;
  const told = new Set(problems.filter((item) => item.type === 'NEGATIVE_STOCK' && item.sourceType === 'ingredient').map((item) => item.sourceId));
  const left = today.low.filter((item) => !told.has(item.ingredientId));
  const [first] = left;
  if (!first) return null;
  const belowZero = left.some((item) => item.status === 'negative');
  if (left.length > 1) return { text: many(left.length), belowZero, ingredient: null };
  return { text: belowZero ? t('Below zero: %@', first.name) : t('Running low: %@', first.name), belowZero, ingredient: { id: first.ingredientId, name: first.name } };
}

function stockRow({ text, belowZero, ingredient }: StockNeed, canAny: Known['canAny']): Need {
  const row: Need = { key: 'stock', text, tone: belowZero ? 'critical' : 'warning', icon: 'package' };
  if (!canAny(['inventory.view'])) return row;
  if (!ingredient) return { ...row, action: t('See them'), to: '/inventory?show=attention' };
  return { ...row, action: canAny(['inventory.manage']) ? t('Count or add stock') : t('See it'), to: `/inventory/${ingredient.id}`, named: ingredient.name };
}

/** Orders that reached the kitchen today. A replacement belongs to its order. */
export const ordersToday = (tickets: readonly { orderId: string }[]): number => new Set(tickets.map((ticket) => ticket.orderId)).size;

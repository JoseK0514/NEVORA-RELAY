// What needs the owner now, most urgent first. The first one is the sentence at the top of Today;
// the others are rows under it.
import type { IconName, Tone } from '../../ui/parts.tsx';
import type { SetupProgress, Today } from './shapes.ts';

export const mayReview = ['exceptions.manage', 'expedite.view', 'diagnostics.view'];
export const maySeePos = ['pos.manage', 'diagnostics.view'];
const maySeeKitchen = ['kitchen.view', 'expedite.view', 'kitchen.work'];

export const recoveryText = 'This location is being recovered. Review open orders and stock.';

export interface Need {
  key: 'recovery' | 'setup' | 'late' | 'old' | 'decisions' | 'pos' | 'problems';
  text: string;
  detail?: string;
  tone: Tone;
  icon: IconName;
  /** Where it is handled, for someone who may open it. */
  to?: string;
}

const count = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export function needsYou(today: Pick<Today, 'attention' | 'oldTickets'>, setup: SetupProgress | null, demo: boolean, canAny: (permissions: string[]) => boolean): Need[] {
  const { inRecovery, lateNow, oldTickets, needsDecision, openExceptions, pos } = today.attention;
  const needs: Need[] = [];
  const settingUp = setup !== null && !setup.complete;
  if (inRecovery) needs.push({ key: 'recovery', text: recoveryText, tone: 'critical', icon: 'firstAid', to: '/setup/recovery' });
  if (lateNow > 0) needs.push({ key: 'late', text: count(lateNow, 'order is late', 'orders are late'), tone: 'warning', icon: 'clock', to: '/today/late' });
  if (oldTickets > 0) {
    const only = today.oldTickets.length === 1 && canAny(['orders.view']) ? today.oldTickets[0] : undefined;
    needs.push({ key: 'old', text: count(oldTickets, 'ticket from an earlier day is still open', 'tickets from earlier days are still open'), tone: 'warning', icon: 'hourglass', to: only ? `/orders/${only.orderId}` : '/today/old' });
  }
  if (needsDecision > 0) needs.push({ key: 'decisions', text: count(needsDecision, 'order needs a decision', 'orders need a decision'), tone: 'warning', icon: 'pencil', to: canAny(maySeeKitchen) ? '/kitchen' : '/orders' });
  // Before the kitchen is live, setting it up comes before anything it would report.
  if (settingUp && !setup.kitchenLive) needs.push({ key: 'setup', text: 'Finish setting up the kitchen', detail: `${setup.completedCount} of ${setup.steps.length} steps done`, tone: 'neutral', icon: 'checklist', to: '/setup/checklist' });
  // The demo has no POS to connect.
  const posOff = pos === null || pos.status === 'disconnected';
  if (!demo && (posOff || pos.status === 'degraded')) {
    needs.push({
      key: 'pos',
      text: posOff ? 'The POS is not connected' : 'The POS connection needs a look',
      tone: posOff ? 'critical' : 'warning',
      icon: posOff ? 'unplugged' : 'alert',
      to: canAny(maySeePos) ? '/setup/pos' : undefined,
    });
  }
  if (openExceptions > 0 && canAny(mayReview)) needs.push({ key: 'problems', text: count(openExceptions, 'problem needs a look', 'problems need a look'), tone: 'warning', icon: 'alertCircle', to: '/setup/problems' });
  return needs;
}

// What needs the owner now, most urgent first. The first one is the sentence at the top of Today;
// the others are rows under it.
import { t } from '../../i18n.ts';
import type { IconName, Tone } from '../../ui/parts.tsx';
import type { SetupProgress, Today } from './shapes.ts';

export const mayReview = ['exceptions.manage', 'expedite.view', 'diagnostics.view'];
export const maySeePos = ['pos.manage', 'diagnostics.view'];
const maySeeKitchen = ['kitchen.view', 'expedite.view', 'kitchen.work'];

export const recoveryText = (): string => t('This location is being recovered. Review open orders and stock.');

export interface Need {
  key: 'recovery' | 'setup' | 'late' | 'old' | 'decisions' | 'pos' | 'problems';
  text: string;
  detail?: string;
  tone: Tone;
  icon: IconName;
  /** Where it is handled, for someone who may open it. */
  to?: string;
}

export function needsYou(today: Pick<Today, 'attention' | 'oldTickets'>, setup: SetupProgress | null, demo: boolean, canAny: (permissions: string[]) => boolean): Need[] {
  const { inRecovery, lateNow, oldTickets, needsDecision, openExceptions, pos } = today.attention;
  const needs: Need[] = [];
  const settingUp = setup !== null && !setup.complete;
  if (inRecovery) needs.push({ key: 'recovery', text: recoveryText(), tone: 'critical', icon: 'firstAid', to: '/setup/recovery' });
  if (lateNow > 0) needs.push({ key: 'late', text: lateNow === 1 ? t('1 order is late') : t('%lld orders are late', lateNow), tone: 'warning', icon: 'clock', to: '/today/late' });
  if (oldTickets > 0) {
    const only = today.oldTickets.length === 1 && canAny(['orders.view']) ? today.oldTickets[0] : undefined;
    needs.push({ key: 'old', text: oldTickets === 1 ? t('1 ticket from an earlier day is still open') : t('%lld tickets from earlier days are still open', oldTickets), tone: 'warning', icon: 'hourglass', to: only ? `/orders/${only.orderId}` : '/today/old' });
  }
  if (needsDecision > 0) needs.push({ key: 'decisions', text: needsDecision === 1 ? t('1 order needs a decision') : t('%lld orders need a decision', needsDecision), tone: 'warning', icon: 'pencil', to: canAny(maySeeKitchen) ? '/kitchen' : '/orders' });
  // Before the kitchen is live, setting it up comes before anything it would report.
  if (settingUp && !setup.kitchenLive) needs.push({ key: 'setup', text: t('Finish setting up the kitchen'), detail: t('%lld of %lld steps done', setup.completedCount, setup.steps.length), tone: 'neutral', icon: 'checklist', to: '/setup/checklist' });
  // The demo has no POS to connect.
  const posOff = pos === null || pos.status === 'disconnected';
  if (!demo && (posOff || pos.status === 'degraded')) {
    needs.push({
      key: 'pos',
      text: posOff ? t('The POS is not connected') : t('The POS connection needs a look'),
      tone: posOff ? 'critical' : 'warning',
      icon: posOff ? 'unplugged' : 'alert',
      to: canAny(maySeePos) ? '/setup/pos' : undefined,
    });
  }
  if (openExceptions > 0 && canAny(mayReview)) needs.push({ key: 'problems', text: openExceptions === 1 ? t('1 problem needs a look') : t('%lld problems need a look', openExceptions), tone: 'warning', icon: 'alertCircle', to: '/setup/problems' });
  return needs;
}

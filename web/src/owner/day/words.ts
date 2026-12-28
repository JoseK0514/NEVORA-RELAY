// How the owner's screens put the server's facts into words. The same wording as the iPad app
// (ios/Relay/Core/Support.swift and the manager screens); nothing here decides anything.
import { locale, t } from '../../i18n.ts';
import { clock, disposition, elapsed, humanize as plain, remakeReason, serviceType } from '../../format.ts';
import { guestNamed, posNamed } from '../../names.ts';
import { display, parseInput, signed, unitLabel } from '../quantity.ts';
import type { OrderDetail, OrderRun, Today } from './shapes.ts';

// Stock is written and typed the same way on every screen.
export { display as amount, parseInput as parseAmount, signed, unitLabel };

export const dash = '—';

/** "kitchen.view" → "Kitchen · view": a code this build has no words for, made readable. */
export const humanize = (value: string): string => plain(value.replaceAll('.', ' · '));

const format = (iso: string, timeZone: string | undefined, options: Intl.DateTimeFormatOptions): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale(), { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(locale(), options).format(date);
  }
};

export const time = clock;

export const dateTime = (iso: string, timeZone?: string): string => format(iso, timeZone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The date alone, for something days away. */
export const dateAlone = (iso: string, timeZone?: string): string => format(iso, timeZone, { month: 'short', day: 'numeric', year: 'numeric' });

/** The time alone for today, the date and time for any other day: two days never read as the same "5:42 PM". */
export function dayAwareTime(iso: string, timeZone: string, now = new Date()): string {
  const day = (at: string) => format(at, timeZone, { year: 'numeric', month: 'numeric', day: 'numeric' });
  return day(iso) === day(now.toISOString()) ? time(iso, timeZone) : dateTime(iso, timeZone);
}

/** "06:00" as "6:00 AM". */
export function clockTime(text: string): string {
  const parts = /^(\d{1,2}):(\d{2})/.exec(text);
  return parts ? time(new Date(Date.UTC(1970, 0, 1, Number(parts[1]), Number(parts[2]))).toISOString(), 'UTC') : text;
}

const dayAt = (day: string): Date | null => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null);

/** A service day ("2026-12-24") as a calendar date, never moved by a time zone. */
export function serviceDay(day: string): string {
  const date = dayAt(day);
  return date ? new Intl.DateTimeFormat(locale(), { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date) : day;
}

/** Why this day cannot be exported, or null. `day` is what a date field holds: empty unless it is a whole date. */
export function whyNotDay(day: string, today: string): string | null {
  if (!day) return t('Enter the whole date: day, month and year.');
  if (!/^2\d{3}-\d{2}-\d{2}$/.test(day)) return t('Check the year.');
  return day > today ? t('That day hasn’t started yet. The latest is %@.', serviceDay(today)) : null;
}

export function shiftDay(day: string, by: number): string {
  const date = dayAt(day);
  if (!date) return day;
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}

/** How long something took: "45 sec", "8 min", "1 hr 5 min". */
export const duration = (seconds: number): string => elapsed(new Date(0).toISOString(), Math.max(0, seconds) * 1000).text;

export const listed = (names: readonly string[]): string => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names);

/** What stops when a restaurant is closed for good, with what is going on there now. */
export function whatCloses({ openTickets, pairedDevices, locations }: { openTickets: number; pairedDevices: number; locations: number }): string {
  const now: string[] = [];
  if (openTickets > 0) now.push(openTickets === 1 ? t('1 open ticket') : t('%lld open tickets', openTickets));
  if (pairedDevices > 0) now.push(pairedDevices === 1 ? t('1 kitchen device') : t('%lld kitchen devices', pairedDevices));
  const said = [t('Its kitchen screens stop, the team loses access and the POS connection ends.')];
  if (locations > 1) said.unshift(t('All %lld locations close.', locations));
  if (now.length > 0) said.push(t('It has %@ right now.', listed(now)));
  return said.join(' ');
}

/** This browser's own time zone. */
export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const join = (parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(' · ');

/** "Dine in · Table 4 · Sam": where an order is going. */
export const placeOf = (order: { serviceType: string; tableRef: string | null; pickupRef: string | null }): string =>
  join([serviceType(order.serviceType), order.tableRef && t('Table %@', order.tableRef), order.pickupRef && guestNamed(order.pickupRef)]);

/** Up to two letters for the circle beside a name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')).toUpperCase();
}

/** The first handoff of each order, most recent first: the rows add up to the number on Today. */
export function completedOrders(tickets: Today['tickets']): Today['tickets'] {
  const seen = new Set<string>();
  return tickets
    .filter((ticket) => ticket.handedOffAt !== null)
    .sort((a, b) => Date.parse(a.handedOffAt ?? '') - Date.parse(b.handedOffAt ?? ''))
    .filter((ticket) => !seen.has(ticket.orderId) && seen.add(ticket.orderId))
    .reverse();
}

/** Those still in the kitchen first, since something can be done about them; then the longest. */
export const lateOrders = (tickets: Today['tickets']): Today['tickets'] =>
  tickets.filter((ticket) => ticket.late).sort((a, b) => Number(a.handedOffAt !== null) - Number(b.handedOffAt !== null) || (b.seconds ?? 0) - (a.seconds ?? 0));

/**
 * A list read in pages, newest first, while its first page keeps refreshing: the first page as it is
 * now, then the rows read before that come after it. A row that new ones pushed off the first page
 * stays; one that is missing although it would still have its place there has left the list.
 * `more` says whether anything comes after the first page.
 */
export function joinPages<T extends { id: string }>(first: readonly T[], more: boolean, older: readonly T[], at: (row: T) => string): T[] {
  const last = first.at(-1);
  if (!more || !last) return [...first];
  const end = Date.parse(at(last));
  const shown = new Set(first.map((row) => row.id));
  return [...first, ...older.filter((row) => Date.parse(at(row)) <= end && !shown.has(row.id) && shown.add(row.id))];
}

export const coverageText = (coverage: { tracked: number; total: number }): string =>
  coverage.tracked === 1 ? t('1 of %lld items tracks stock', coverage.total) : t('%lld of %lld items track stock', coverage.tracked, coverage.total);

/** What to do next about recipes: ten at a time, and the number itself once it is small. */
export const recipesLeft = (count: number): string =>
  count > 10 ? t('Add recipes for your next ten') : count === 1 ? t('1 item has no recipe yet') : t('%lld items have no recipe yet', count);

/** The same words the kitchen screens use, so an order reads the same everywhere. */
export function kitchenWords(state: string): string {
  switch (state) {
    case 'queued':
      return t('Not started');
    case 'preparing':
      return t('Started');
    case 'active':
      return t('In progress');
    case 'ready':
      return t('Ready');
    case 'handed_off':
      return t('Handed off');
    case 'canceled':
      return t('Canceled');
    default:
      return humanize(state);
  }
}

export const remakeName = (attemptNumber: number): string => (attemptNumber > 2 ? t('remake %lld', attemptNumber - 1) : t('remake'));

/** How long this trip through the kitchen took, or has taken so far. */
export function kitchenTime(run: Pick<OrderRun, 'seconds' | 'late' | 'handedOffAt'>): string | null {
  if (run.seconds === null || run.seconds === undefined) return null;
  const taken = duration(run.seconds);
  if (run.handedOffAt) return run.late ? t('In the kitchen for %@ · late', taken) : t('In the kitchen for %@', taken);
  return run.late ? t('In the kitchen for %@ so far · late', taken) : t('In the kitchen for %@ so far', taken);
}

export const dispositionName = disposition;

/** What can have happened to food that was made and not sent out. The same four everywhere. */
export const DISPOSITIONS = ['waste', 'comped', 'staff_meal', 'served_anyway'] as const;

/** What closing a ticket does to stock, worked out from its portions as they are now. */
export function closing(run: Pick<OrderRun, 'attempts'>): { untouched: number; started: number; cooked: string; notCooked: string; kept: string } {
  const current = run.attempts.filter((a) => a.current && a.state !== 'canceled');
  const untouched = current.filter((a) => a.state === 'queued').length;
  const started = current.length - untouched;
  return {
    untouched,
    started,
    cooked: untouched === 1 ? t('Deducts the ingredients of the portion nobody started.') : untouched > 1 ? t('Deducts the ingredients of the %lld portions nobody started.', untouched) : t('Nothing more is deducted: every portion was started.'),
    notCooked: untouched === 1 ? t('Deducts nothing for the portion nobody started.') : untouched > 1 ? t('Deducts nothing for the %lld portions nobody started.', untouched) : t('Nothing more is deducted.'),
    kept:
      started === 1
        ? t('1 portion was already started. What was already deducted stays deducted either way.')
        : started > 1
          ? t('%lld portions were already started. What was already deducted stays deducted either way.', started)
          : t('What was already deducted stays deducted either way.'),
  };
}

/** How a ticket nobody finished on a screen was closed. */
export const closedHow = (outcome: 'cooked' | 'not_cooked'): string => (outcome === 'cooked' ? t('It was cooked') : t('It was not cooked'));

/** The ticket of this order that a manager closed last, with when. */
export function closedTicket(detail: Pick<OrderDetail, 'runs' | 'timeline'>): { outcome: 'cooked' | 'not_cooked'; by: string | null; at: string | null } | null {
  const run = detail.runs.at(-1);
  if (!run?.closedOutcome) return null;
  return { outcome: run.closedOutcome, by: run.closedBy, at: detail.timeline.findLast((entry) => entry.kind === 'ticket_closed')?.at ?? run.handedOffAt };
}

/** Why the kitchen cannot start an item. The server sends a short name for the reason. */
export const blockedReason = (reason: string): string => (reason === 'unrouted' ? t('No station is set for this item') : humanize(reason));

const audit = (): Record<string, string> => ({
  'demo.order.sent': t('Practice order sent'),
  'demo.ended': t('Practice kitchen closed'),
  'demo.review.parked': t('POS update failed'),
  'access.device.enrolled': t('Device paired'),
  'access.device.revoked': t('Device removed'),
  'access.enrollment.created': t('Pairing code created'),
  'access.grant.updated': t('Access changed'),
  'access.invitation.created': t('Invitation created'),
  'access.invitation.redeemed': t('Invitation accepted'),
  'access.invitation.revoked': t('Invitation canceled'),
  'access.member.revoked': t('Access removed'),
  'access.member.left': t('Left the team'),
  'business.handed_over': t('Restaurant handed over'),
  'business.closed': t('Restaurant closed'),
  'access.email.changed': t('Email changed'),
  'access.password.created': t('Password created'),
  'access.password.reset_by_email': t('New password chosen by email'),
  'access.sessions.ended': t('Signed out other devices'),
  'access.password_reset.created': t('Password code created'),
  'access.password_reset.used': t('Password changed with a code'),
  'access.recovery_code.created': t('Recovery code created'),
  'access.recovery_code.used': t('Password changed with a recovery code'),
  'access.pin.set': t('PIN changed'),
  'business.created': t('Restaurant created'),
  'config.location.updated': t('Location settings changed'),
  'config.menu_category.routed': t('Menu category sent to stations'),
  'config.menu_item.mapped': t('Menu item routing changed'),
  'config.recipe.published': t('Recipe published'),
  'config.station.created': t('Station added'),
  'config.station.updated': t('Station changed'),
  'config.station.work_moved': t('Station’s work moved to another station'),
  'exception.item_routed': t('Station chosen for an item'),
  'exception.resolved': t('Exception resolved'),
  'export.created': t('Export created'),
  'inventory.conversion.set': t('Pack size saved'),
  'inventory.count.finalized': t('Stock count finalized'),
  'inventory.count.needs_recount': t('Stock count marked for recount'),
  'inventory.count.opened': t('Stock count started'),
  'inventory.count.recorded': t('Counted amount entered'),
  'inventory.count.voided': t('Stock count discarded'),
  'inventory.ingredient.created': t('Ingredient added'),
  'inventory.ingredient.updated': t('Ingredient changed'),
  'inventory.movement.corrected': t('Stock entry reversed'),
  'inventory.received': t('Stock received'),
  'inventory.spoilage.recorded': t('Spoilage recorded'),
  'kitchen.change.resolved': t('Changed item decided'),
  'kitchen.handoff.committed': t('Order handed off'),
  'kitchen.handoff.undone': t('Hand off undone'),
  'kitchen.remake.requested': t('Remake ordered'),
  'kitchen.replacement_run.opened': t('Replacement sent to the kitchen'),
  'kitchen.task.ready': t('Portion marked ready'),
  'kitchen.task.recalled': t('Portion marked not ready'),
  'kitchen.task.started': t('Portion started'),
  'kitchen.task.start_undone': t('Start undone'),
  'kitchen.ticket.closed': t('Ticket closed by a manager'),
  'location.created': t('Location added'),
  'order.revision.applied': t('Order updated from the POS'),
  'orders.reprocessed': t('Order tried again'),
  'pos.connected': t('POS connected'),
  'pos.disconnected': t('POS disconnected'),
  'pos.job.failed': t('POS update failed'),
  'pos.job.reprocessed': t('POS update applied'),
  'pos.job.retried': t('Failed POS work retried'),
  'pos.location.mapped': t('POS location chosen'),
  'pos.menu.imported': t('Menu updated from the POS'),
  'pos.reconcile.requested': t('Check for missed tickets requested'),
  'recovery.started': t('Recovery started'),
  'recovery.decision.recorded': t('Recovery item reviewed'),
  'recovery.resumed': t('Service resumed after recovery'),
});

/** How an order stands with the POS. */
export const orderWords = (state: string): string => ({ completed: t('Completed'), canceled: t('Canceled') })[state] ?? humanize(state);

const paymentWords = (state: string): string =>
  ({ unpaid: t('Unpaid'), paid: t('Paid'), partially_refunded: t('Partially refunded'), refunded: t('Refunded') })[state] ?? humanize(state);

/** The sale and its payment. "Open" alone is said of an exception elsewhere, and Spanish needs to know of what. */
export function saleWords(state: string, payment: string): string {
  const paid = paymentWords(payment);
  if (state === 'open') return t('Open · %@', paid);
  return `${orderWords(state)} · ${paid}`;
}

/** Stock held for a portion: still held, used, or let go. */
export const reservationWords = (state: string): string => ({ active: t('Active'), consumed: t('Consumed'), released: t('Released') })[state] ?? humanize(state);

/** What an exception is about, over its card. */
export const problemName = (type: string): string =>
  ({
    UNROUTED_ITEM: t('Unrouted item'),
    MISSING_RECIPE: t('Missing recipe'),
    UNMAPPED_MODIFIER: t('Unmapped modifier'),
    NEGATIVE_STOCK: t('Negative stock'),
    INCOMPLETE_STOCK_ESTIMATE: t('Incomplete stock estimate'),
    LATE_CHANGE_AFTER_HANDOFF: t('Late change after handoff'),
    POS_CONNECTION_INVALID: t('Pos connection invalid'),
    POS_CONNECTION_DEGRADED: t('Pos connection degraded'),
    ORDER_INTAKE_FAILED: t('POS order update'),
    RECONCILIATION_FAILED: t('Check for missed tickets'),
  })[type] ?? humanize(type.toLowerCase());

/** The note this app sends when an order or a balance is confirmed after a restore. */
export const REVIEWED = 'Reviewed after restore';
/** And the one it sends when a count is thrown away. */
export const DISCARDED = 'Discarded before finalizing';

/** A reason the app or the server wrote by itself, in the reader's words. One that a person typed stays as typed. */
export function knownReason(reason: string): string {
  const count = /^(Count|Opening count): (\S+)( .+)? counted, (\S+)( .+)? expected$/.exec(reason);
  if (count) {
    const [, kind, counted = '', , expected = ''] = count;
    const unit = count[3] ? ` ${unitLabel(count[3].trim())}` : '';
    return kind === 'Count' ? t('Count: %@ counted, %@ expected', counted + unit, expected + unit) : t('Opening count: %@ counted, %@ expected', counted + unit, expected + unit);
  }
  return knownReasons()[reason] ?? remakeReason(reason);
}

const knownReasons = (): Record<string, string> => ({
  [REVIEWED]: t('Reviewed after restore'),
  [DISCARDED]: t('Discarded before finalizing'),
  'Closed by a manager: it was cooked.': t('Closed by a manager: it was cooked.'),
  'Closed by a manager: it was not cooked.': t('Closed by a manager: it was not cooked.'),
  'Opening count': t('Opening count'),
  'Start undone': t('Start undone'),
  'Start undone: the count already included this': t('Start undone: the count already included this'),
  'Quantity reduced in the POS before cooking started.': t('Quantity reduced in the POS before cooking started.'),
  'Removed in the POS before cooking started.': t('Removed in the POS before cooking started.'),
  'The recipe was added.': t('The recipe was added.'),
  'Removed from the order.': t('Removed from the order.'),
  'Item is now routed.': t('Item is now routed.'),
  'Queued again after the cause was fixed.': t('Queued again after the cause was fixed.'),
  'Balance returned to zero or above.': t('Balance returned to zero or above.'),
  'The POS connection is delivering orders again.': t('The POS connection is delivering orders again.'),
  'Stock moved during the count and its timing could not be confirmed. Count again.': t('Stock moved during the count and its timing could not be confirmed. Count again.'),
  'An earlier entry for this ingredient was corrected during the count. Count again.': t('An earlier entry for this ingredient was corrected during the count. Count again.'),
});

export const auditAction = (action: string): string => audit()[action] ?? humanize(action);

const permissions = (): Record<string, string> => ({
  'business.manage': t('Manage the business'),
  'team.manage': t('Invite people and change access'),
  'team.kitchen': t('Set PINs for kitchen and pass staff, and remove them'),
  'devices.manage': t('Pair and remove devices'),
  'pos.manage': t('Connect and manage the POS'),
  'config.manage': t('Change stations, routing and settings'),
  'recipes.manage': t('Publish recipes'),
  'inventory.view': t('See stock'),
  'inventory.manage': t('Receive stock, record spoilage and count'),
  'inventory.correct': t('Finalize counts and reverse stock entries'),
  'kitchen.view': t('See the whole kitchen'),
  'kitchen.work': t('Start and finish tickets'),
  'expedite.view': t('See the pass'),
  'kitchen.handoff': t('Hand off orders'),
  'kitchen.resolve': t('Decide on changed items'),
  'kitchen.remake': t('Order remakes and replacements'),
  'orders.view': t('See orders and history'),
  'exceptions.manage': t('Resolve exceptions'),
  'audit.view': t('See the audit log'),
  'export.run': t('Export records'),
  'diagnostics.view': t('See diagnostics'),
});
export const permissionLabel = (permission: string): string => permissions()[permission] ?? humanize(permission);

export const posEvent = (type: string): string => ({ 'order.created': t('New order'), 'order.updated': t('Order changed') })[type] ?? humanize(type);

export function posOutcome(value: string): string {
  switch (value.toLowerCase()) {
    case 'applied':
      return t('Applied');
    case 'duplicate':
      return t('Repeat delivery, ignored');
    case 'stale':
      return t('Out of date, ignored');
    case 'failed':
      return t('Failed');
    case 'pending':
    case 'received':
      return t('Waiting');
    default:
      return humanize(value.toLowerCase());
  }
}

export const jobName = (type: string): string => ({ ingest: t('Applying a ticket from the POS'), reconcile: t('Checking for missed tickets') })[type] ?? humanize(type);
/** How far POS work that failed has come. Asking for a retry only queues it. */
export const jobStateName = (state: string | null): string =>
  ({
    needs_review: t('Failed · needs review'),
    pending: t('Retry queued'),
    leased: t('Retrying'),
    retry_wait: t('Waiting to retry'),
    succeeded: t('Processed by the server'),
  })[state ?? ''] ?? t('Check Failed work under POS connection.');
export const jobRunning = (state: string | null): boolean => state === 'pending' || state === 'leased' || state === 'retry_wait';
export const supportLevel = (level: string): string => humanize(level);

export function connectionExplanation(status: string): string {
  switch (status) {
    case 'connected':
      return t('Signed in to the POS. Choose which POS location this kitchen serves.');
    case 'mapped':
      return t('Relay is connected and waits for the first order.');
    case 'verified':
      return t('Orders from the POS are arriving.');
    case 'degraded':
      return t('Recent events failed or stopped arriving. Tickets may be missing until this is fixed.');
    case 'disconnected':
      return t('Not connected. New tickets are not arriving.');
    default:
      return humanize(status);
  }
}

export const resolutionName = (value: string): string => ({
    fixed: t('Fixed the cause'),
    accepted: t('Accepted as is'),
    dismissed: t('Not a problem'),
    replacement_run_opened: t('Replacement run opened'),
    disconnected: t('Disconnected'),
    reprocessed: t('Processed by the server'),
    cleared: t('Cleared'),
    recovered: t('Recovered'),
  })[value] ?? humanize(value);

export function decisionWords(subject: string, decision: string): string {
  switch (decision) {
    case 'confirm_state':
      return t('Order confirmed as shown');
    case 'accept_balance':
      return t('Restored stock balance accepted');
    case 'set_counted':
      return t('Stock set to a new count');
    default:
      return `${humanize(subject)} · ${humanize(decision)}`;
  }
}

export const deviceMode = (mode: string): string => (mode === 'station' ? t('Station screen') : mode === 'expediter' ? t('Pass screen') : t('Manager device'));

export const zoneName = (zone: string): string => zone.replaceAll('_', ' ');

/** “New York”, from “America/New_York”. */
export const zoneCity = (zone: string): string => zoneName(zone.split('/').at(-1) ?? zone);

/**
 * Whose clock the times on screen are by, for someone looking from somewhere else; null where both
 * clocks show the same, now and in half a year (summer time does not begin everywhere on one day).
 */
export function zoneNote(zone: string, here: string, now = new Date()): string | null {
  const HALF_A_YEAR = 182 * 86_400_000;
  const reads = (at: Date, timeZone: string) => new Intl.DateTimeFormat(locale(), { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
  try {
    if ([now, new Date(now.getTime() + HALF_A_YEAR)].every((at) => reads(at, zone) === reads(at, here))) return null;
  } catch {
    // A zone this browser does not know: say which one it is.
  }
  return t('Times are %@ time', zoneCity(zone));
}

/** Several hundred time zones are only usable with a search. */
export function zonesMatching(zones: readonly string[], search: string): string[] {
  const words = search.trim().toLowerCase();
  return words ? zones.filter((zone) => zoneName(zone).toLowerCase().includes(words)) : [...zones];
}

export const pinWellFormed = (pin: string): boolean => /^\d{4,8}$/.test(pin);
export const reasonValid = (text: string): boolean => text.trim().length >= 3;

/** A POS goes by its own name; the one that Relay brings along has none of its own. */
export const providerName = posNamed;

/** Who did it: a person's name as it is, and the server's own name for what the POS sent. */
export const actorName = (name: string): string => (name === 'POS intake' ? t('POS intake') : name === 'Deleted account' ? t('Deleted account') : name);

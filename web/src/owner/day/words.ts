// How the owner's screens put the server's facts into words. The same wording as the iPad app
// (ios/Relay/Core/Support.swift and the manager screens); nothing here decides anything.
import { clock, disposition, elapsed, humanize as plain, serviceType } from '../../format.ts';
import type { OrderDetail, OrderRun, Today } from './shapes.ts';

// Stock is written and typed the same way on every screen.
export { display as amount, parseInput as parseAmount, signed, unitLabel } from '../quantity.ts';

const EN = 'en-US';

export const dash = '—';

/** "kitchen.view" → "Kitchen · view": a code this build has no words for, made readable. */
export const humanize = (value: string): string => plain(value.replaceAll('.', ' · '));

const format = (iso: string, timeZone: string | undefined, options: Intl.DateTimeFormatOptions): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(EN, { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(EN, options).format(date);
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
  return date ? new Intl.DateTimeFormat(EN, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date) : day;
}

/** Why this day cannot be exported, or null. `day` is what a date field holds: empty unless it is a whole date. */
export function whyNotDay(day: string, today: string): string | null {
  if (!day) return 'Enter the whole date: day, month and year.';
  if (!/^2\d{3}-\d{2}-\d{2}$/.test(day)) return 'Check the year.';
  return day > today ? `That day hasn’t started yet. The latest is ${serviceDay(today)}.` : null;
}

export function shiftDay(day: string, by: number): string {
  const date = dayAt(day);
  if (!date) return day;
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}

/** How long something took: "45 sec", "8 min", "1 hr 5 min". */
export const duration = (seconds: number): string => elapsed(new Date(0).toISOString(), Math.max(0, seconds) * 1000).text;

export const listed = (names: readonly string[]): string => new Intl.ListFormat(EN, { type: 'conjunction' }).format(names);

const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What stops when a restaurant is closed for good, with what is going on there now. */
export function whatCloses({ openTickets, pairedDevices, locations }: { openTickets: number; pairedDevices: number; locations: number }): string {
  const now = [openTickets > 0 ? some(openTickets, 'open ticket', 'open tickets') : '', pairedDevices > 0 ? some(pairedDevices, 'kitchen device', 'kitchen devices') : ''].filter(Boolean);
  return `${locations > 1 ? `All ${locations} locations close. ` : ''}Its kitchen screens stop, the team loses access and the POS connection ends.${now.length > 0 ? ` It has ${listed(now)} right now.` : ''}`;
}

/** This browser's own time zone. */
export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const join = (parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(' · ');

/** "Dine in · Table 4 · Sam": where an order is going. */
export const placeOf = (order: { serviceType: string; tableRef: string | null; pickupRef: string | null }): string =>
  join([serviceType(order.serviceType), order.tableRef && `Table ${order.tableRef}`, order.pickupRef]);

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
  coverage.tracked === 1 ? `1 of ${coverage.total} items tracks stock` : `${coverage.tracked} of ${coverage.total} items track stock`;

/** The same words the kitchen screens use, so an order reads the same everywhere. */
export function kitchenWords(state: string): string {
  switch (state) {
    case 'queued':
      return 'Not started';
    case 'preparing':
      return 'Started';
    case 'active':
      return 'In progress';
    case 'ready':
      return 'Ready';
    case 'handed_off':
      return 'Handed off';
    case 'canceled':
      return 'Canceled';
    default:
      return humanize(state);
  }
}

export const remakeName = (attemptNumber: number): string => (attemptNumber > 2 ? `remake ${attemptNumber - 1}` : 'remake');

/** How long this trip through the kitchen took, or has taken so far. */
export function kitchenTime(run: Pick<OrderRun, 'seconds' | 'late' | 'handedOffAt'>): string | null {
  if (run.seconds === null || run.seconds === undefined) return null;
  return `In the kitchen for ${duration(run.seconds)}${run.handedOffAt ? '' : ' so far'}${run.late ? ' · late' : ''}`;
}

export const dispositionName = disposition;

/** What can have happened to food that was made and not sent out. The same four everywhere. */
export const DISPOSITIONS = ['waste', 'comped', 'staff_meal', 'served_anyway'] as const;

const portions = (n: number): string => (n === 1 ? '1 portion' : `${n} portions`);

/** What closing a ticket does to stock, worked out from its portions as they are now. */
export function closing(run: Pick<OrderRun, 'attempts'>): { untouched: number; started: number; cooked: string; notCooked: string; kept: string } {
  const current = run.attempts.filter((a) => a.current && a.state !== 'canceled');
  const untouched = current.filter((a) => a.state === 'queued').length;
  const started = current.length - untouched;
  const nobody = `the ${untouched === 1 ? 'portion' : portions(untouched)} nobody started`;
  return {
    untouched,
    started,
    cooked: untouched > 0 ? `Deducts the ingredients of ${nobody}.` : 'Nothing more is deducted: every portion was started.',
    notCooked: untouched > 0 ? `Deducts nothing for ${nobody}.` : 'Nothing more is deducted.',
    kept: started > 0 ? `${portions(started)} ${started === 1 ? 'was' : 'were'} already started. What was already deducted stays deducted either way.` : 'What was already deducted stays deducted either way.',
  };
}

/** How a ticket nobody finished on a screen was closed. */
export const closedHow = (outcome: 'cooked' | 'not_cooked'): string => (outcome === 'cooked' ? 'It was cooked' : 'It was not cooked');

/** The ticket of this order that a manager closed last, with when. */
export function closedTicket(detail: Pick<OrderDetail, 'runs' | 'timeline'>): { outcome: 'cooked' | 'not_cooked'; by: string | null; at: string | null } | null {
  const run = detail.runs.at(-1);
  if (!run?.closedOutcome) return null;
  return { outcome: run.closedOutcome, by: run.closedBy, at: detail.timeline.findLast((entry) => entry.kind === 'ticket_closed')?.at ?? run.handedOffAt };
}

/** Why the kitchen cannot start an item. The server sends a short name for the reason. */
export const blockedReason = (reason: string): string => (reason === 'unrouted' ? 'No station is set for this item' : humanize(reason));

const AUDIT: Record<string, string> = {
  'access.device.enrolled': 'Device paired',
  'access.device.revoked': 'Device removed',
  'access.enrollment.created': 'Pairing code created',
  'access.grant.updated': 'Access changed',
  'access.invitation.created': 'Invitation created',
  'access.invitation.redeemed': 'Invitation accepted',
  'access.invitation.revoked': 'Invitation canceled',
  'access.member.revoked': 'Access removed',
  'access.member.left': 'Left the team',
  'business.handed_over': 'Restaurant handed over',
  'business.closed': 'Restaurant closed',
  'access.email.changed': 'Email changed',
  'access.password.created': 'Password created',
  'access.password.reset_by_email': 'New password chosen by email',
  'access.sessions.ended': 'Signed out other devices',
  'access.password_reset.created': 'Password code created',
  'access.password_reset.used': 'Password changed with a code',
  'access.recovery_code.created': 'Recovery code created',
  'access.recovery_code.used': 'Password changed with a recovery code',
  'access.pin.set': 'PIN changed',
  'business.created': 'Restaurant created',
  'config.location.updated': 'Location settings changed',
  'config.menu_category.routed': 'Menu category sent to stations',
  'config.menu_item.mapped': 'Menu item routing changed',
  'config.recipe.published': 'Recipe published',
  'config.station.created': 'Station added',
  'config.station.updated': 'Station changed',
  'config.station.work_moved': 'Station’s work moved to another station',
  'exception.item_routed': 'Station chosen for an item',
  'exception.resolved': 'Exception resolved',
  'export.created': 'Export created',
  'inventory.conversion.set': 'Pack size saved',
  'inventory.count.finalized': 'Stock count finalized',
  'inventory.count.needs_recount': 'Stock count marked for recount',
  'inventory.count.opened': 'Stock count started',
  'inventory.count.recorded': 'Counted amount entered',
  'inventory.count.voided': 'Stock count discarded',
  'inventory.ingredient.created': 'Ingredient added',
  'inventory.ingredient.updated': 'Ingredient changed',
  'inventory.movement.corrected': 'Stock entry reversed',
  'inventory.received': 'Stock received',
  'inventory.spoilage.recorded': 'Spoilage recorded',
  'kitchen.change.resolved': 'Changed item decided',
  'kitchen.handoff.committed': 'Order handed off',
  'kitchen.handoff.undone': 'Hand off undone',
  'kitchen.remake.requested': 'Remake ordered',
  'kitchen.replacement_run.opened': 'Replacement sent to the kitchen',
  'kitchen.task.ready': 'Portion marked ready',
  'kitchen.task.recalled': 'Portion marked not ready',
  'kitchen.task.started': 'Portion started',
  'kitchen.ticket.closed': 'Ticket closed by a manager',
  'location.created': 'Location added',
  'order.revision.applied': 'Order updated from the POS',
  'orders.reprocessed': 'Order tried again',
  'pos.connected': 'POS connected',
  'pos.disconnected': 'POS disconnected',
  'pos.job.retried': 'Failed POS work retried',
  'pos.location.mapped': 'POS location chosen',
  'pos.menu.imported': 'Menu updated from the POS',
  'pos.reconcile.requested': 'Check for missed tickets requested',
  'recovery.started': 'Recovery started',
  'recovery.decision.recorded': 'Recovery item reviewed',
  'recovery.resumed': 'Service resumed after recovery',
};
export const auditAction = (action: string): string => AUDIT[action] ?? humanize(action);

const PERMISSIONS: Record<string, string> = {
  'business.manage': 'Manage the business',
  'team.manage': 'Invite people and change access',
  'team.kitchen': 'Set PINs for kitchen and pass staff, and remove them',
  'devices.manage': 'Pair and remove devices',
  'pos.manage': 'Connect and manage the POS',
  'config.manage': 'Change stations, routing and settings',
  'recipes.manage': 'Publish recipes',
  'inventory.view': 'See stock',
  'inventory.manage': 'Receive stock, record spoilage and count',
  'inventory.correct': 'Finalize counts and reverse stock entries',
  'kitchen.view': 'See the whole kitchen',
  'kitchen.work': 'Start and finish tickets',
  'expedite.view': 'See the pass',
  'kitchen.handoff': 'Hand off orders',
  'kitchen.resolve': 'Decide on changed items',
  'kitchen.remake': 'Order remakes and replacements',
  'orders.view': 'See orders and history',
  'exceptions.manage': 'Resolve exceptions',
  'audit.view': 'See the audit log',
  'export.run': 'Export records',
  'diagnostics.view': 'See diagnostics',
};
export const permissionLabel = (permission: string): string => PERMISSIONS[permission] ?? humanize(permission);

export const posEvent = (type: string): string => ({ 'order.created': 'New order', 'order.updated': 'Order changed' })[type] ?? humanize(type);

export function posOutcome(value: string): string {
  switch (value.toLowerCase()) {
    case 'applied':
      return 'Applied';
    case 'duplicate':
      return 'Repeat delivery, ignored';
    case 'stale':
      return 'Out of date, ignored';
    case 'failed':
      return 'Failed';
    case 'pending':
    case 'received':
      return 'Waiting';
    default:
      return humanize(value.toLowerCase());
  }
}

export const jobName = (type: string): string => ({ ingest: 'Applying a ticket from the POS', reconcile: 'Checking for missed tickets' })[type] ?? humanize(type);
export const supportLevel = (level: string): string => (level === 'simulated' ? 'Simulated · for development and testing' : humanize(level));

export function connectionExplanation(status: string): string {
  switch (status) {
    case 'connected':
      return 'Signed in to the POS. Choose which POS location this kitchen serves.';
    case 'mapped':
      return 'Linked to a POS location. No ticket has been received and applied yet.';
    case 'verified':
      return 'A ticket from the POS has been received and applied.';
    case 'degraded':
      return 'Recent events failed or stopped arriving. Tickets may be missing until this is fixed.';
    case 'disconnected':
      return 'Not connected. New tickets are not arriving.';
    default:
      return humanize(status);
  }
}

export const resolutionName = (value: string): string => ({ fixed: 'Fixed the cause', accepted: 'Accepted as is', dismissed: 'Not a problem' })[value] ?? humanize(value);

export function decisionWords(subject: string, decision: string): string {
  switch (decision) {
    case 'confirm_state':
      return 'Order confirmed as shown';
    case 'accept_balance':
      return 'Restored stock balance accepted';
    case 'set_counted':
      return 'Stock set to a new count';
    default:
      return `${humanize(subject)} · ${humanize(decision)}`;
  }
}

export const deviceMode = (mode: string): string => (mode === 'station' ? 'Station screen' : mode === 'expediter' ? 'Pass screen' : 'Manager device');

export const zoneName = (zone: string): string => zone.replaceAll('_', ' ');

/** “New York”, from “America/New_York”. */
const zoneCity = (zone: string): string => zoneName(zone.split('/').at(-1) ?? zone);

/**
 * Whose clock the times on screen are by, for someone looking from somewhere else; null where both
 * clocks show the same, now and in half a year (summer time does not begin everywhere on one day).
 */
export function zoneNote(zone: string, here: string, now = new Date()): string | null {
  const HALF_A_YEAR = 182 * 86_400_000;
  const reads = (at: Date, timeZone: string) => new Intl.DateTimeFormat(EN, { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
  try {
    if ([now, new Date(now.getTime() + HALF_A_YEAR)].every((at) => reads(at, zone) === reads(at, here))) return null;
  } catch {
    // A zone this browser does not know: say which one it is.
  }
  return `Times are ${zoneCity(zone)} time`;
}

/** Several hundred time zones are only usable with a search. */
export function zonesMatching(zones: readonly string[], search: string): string[] {
  const words = search.trim().toLowerCase();
  return words ? zones.filter((zone) => zoneName(zone).toLowerCase().includes(words)) : [...zones];
}

export const pinWellFormed = (pin: string): boolean => /^\d{4,8}$/.test(pin);
export const reasonValid = (text: string): boolean => text.trim().length >= 3;

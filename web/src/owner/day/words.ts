// How the owner's screens put the server's facts into words. The same wording as the iPad app
// (ios/Relay/Core/Support.swift and the manager screens); nothing here decides anything.
import { clock, disposition, elapsed, humanize as plain, serviceType } from '../../format.ts';
import type { OrderRun, Today } from './shapes.ts';

const EN = 'en-US';

export const dash = '—';

/** "kitchen.view" → "Kitchen · view": a code this build has no words for, made readable. */
export const humanize = (value: string): string => plain(value.replaceAll('.', ' · '));

const format = (iso: string, timeZone: string, options: Intl.DateTimeFormatOptions): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(EN, { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(EN, options).format(date);
  }
};

export const time = clock;

export const dateTime = (iso: string, timeZone: string): string => format(iso, timeZone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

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

export function shiftDay(day: string, by: number): string {
  const date = dayAt(day);
  if (!date) return day;
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}

/** How long something took: "45 sec", "8 min", "1 hr 5 min". */
export const duration = (seconds: number): string => elapsed(new Date(0).toISOString(), Math.max(0, seconds) * 1000).text;

const MEASURED = new Set(['kg', 'g', 'lb', 'oz', 'l', 'ml', 'L']);
export const unitLabel = (unit: string): string => (unit === 'l' ? 'L' : unit);

/** Weights and volumes keep three places ("4.850 kg"); counts drop trailing zeros ("9 each"). */
export function amount(text: string | null | undefined, unit?: string | null): string {
  if (text === null || text === undefined) return dash;
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  const places = { minimumFractionDigits: unit && MEASURED.has(unit) ? 3 : 0, maximumFractionDigits: 3 };
  // The decimal text goes in as it is, so a long quantity is never rounded through a float.
  const number = new Intl.NumberFormat(EN, places).format(text as unknown as number);
  return unit ? `${number} ${unitLabel(unit)}` : number;
}

/** A signed change such as "−0.150 kg" or "+1 each". */
export function signed(text: string, unit?: string | null): string {
  const size = amount(text.replace(/^-/, ''), unit);
  if (/^-?0+(\.0+)?$/.test(text)) return size;
  return `${text.startsWith('-') ? '−' : '+'}${size}`;
}

/** What a person typed, as the plain decimal the server takes, or null when it is not an amount. */
export function parseAmount(text: string): string | null {
  const plainText = text.trim().replaceAll(',', '');
  return /^\d{1,12}(\.\d{1,6})?$/.test(plainText) ? plainText : null;
}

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

export const lateOrders = (tickets: Today['tickets']): Today['tickets'] => tickets.filter((ticket) => ticket.late).sort((a, b) => b.seconds - a.seconds);

/** The orders already shown, then the older ones that are not among them. */
export function joinPages<T extends { id: string }>(first: readonly T[], older: readonly T[]): T[] {
  const shown = new Set(first.map((order) => order.id));
  return [...first, ...older.filter((order) => !shown.has(order.id) && shown.add(order.id))];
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

export const replacementName = (generation: number): string => (generation > 2 ? `Replacement ${generation - 1}` : 'Replacement');
export const remakeName = (attemptNumber: number): string => (attemptNumber > 2 ? `remake ${attemptNumber - 1}` : 'remake');

/** How long this trip through the kitchen took, or has taken so far. */
export function kitchenTime(run: Pick<OrderRun, 'seconds' | 'late' | 'handedOffAt'>): string | null {
  if (run.seconds === null || run.seconds === undefined) return null;
  return `In the kitchen for ${duration(run.seconds)}${run.handedOffAt ? '' : ' so far'}${run.late ? ' · late' : ''}`;
}

export const dispositionName = disposition;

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
  'access.pin.set': 'PIN changed',
  'business.created': 'Restaurant created',
  'config.location.updated': 'Location settings changed',
  'config.menu_item.mapped': 'Menu item routing changed',
  'config.recipe.published': 'Recipe published',
  'config.station.created': 'Station added',
  'config.station.updated': 'Station changed',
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
  'kitchen.remake.requested': 'Remake ordered',
  'kitchen.replacement_run.opened': 'Replacement sent to the kitchen',
  'kitchen.task.ready': 'Portion marked ready',
  'kitchen.task.recalled': 'Portion marked not ready',
  'kitchen.task.started': 'Portion started',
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

/** Several hundred time zones are only usable with a search. */
export function zonesMatching(zones: readonly string[], search: string): string[] {
  const words = search.trim().toLowerCase();
  return words ? zones.filter((zone) => zoneName(zone).toLowerCase().includes(words)) : [...zones];
}

export const pinWellFormed = (pin: string): boolean => /^\d{4,8}$/.test(pin);
export const reasonValid = (text: string): boolean => text.trim().length >= 3;

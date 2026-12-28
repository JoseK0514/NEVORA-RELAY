// What the server answers to the owner's day, setup and records. The same shapes the iPad app
// decodes (ios/Relay/Core/Models.swift). Quantities are decimal text and stay exact.

export interface StationRef {
  id: string;
  label: string;
}

export interface Today {
  serviceDay: string;
  targetTicketMinutes: number;
  numbers: { ordersCompleted: number; averageTicketSeconds: number | null; lateOrders: number; remakes: number; runningLow: number; wasted: number };
  attention: { lateNow: number; oldTickets: number; needsDecision: number; openExceptions: number; unclassifiedPortions: number; inRecovery: boolean; pos: { status: string; displayName: string } | null };
  tickets: {
    runId: string;
    orderId: string;
    displayReference: string;
    serviceType: string;
    tableRef: string | null;
    pickupRef: string | null;
    replacement: boolean;
    openedAt: string;
    handedOffAt: string | null;
    /** Null for a ticket a manager closed: nobody tapped it, so its time is not known. */
    seconds: number | null;
    late: boolean | null;
    closedByManager: boolean;
  }[];
  /** Still open from an earlier service day, and not among today's. */
  oldTickets: { runId: string; orderId: string; displayReference: string; serviceType: string; tableRef: string | null; pickupRef: string | null; openedAt: string }[];
  remakes: { attemptId: string; orderId: string; displayReference: string; itemName: string | null; reason: string | null; at: string }[];
  low: { ingredientId: string; name: string; baseUnit: string; onHand: string; available: string; lowStockThreshold: string | null; status: string }[];
  waste: {
    id: string;
    /** "prepared" for food that was made and thrown away, "ingredient" for stock thrown away unused. */
    kind: string;
    name: string | null;
    quantity: string;
    unit: string | null;
    reason: string | null;
    at: string;
    by: string | null;
    orderId: string | null;
    displayReference: string | null;
    ingredientId: string | null;
  }[];
  coverage: { tracked: number; total: number };
}

export type { SetupProgress } from '../stock/types.ts';

export interface Overview {
  serviceDay: string;
  kitchen: { cooking: number; ready: number; held: number; needsDecision: number; handedOffToday: number; ordersToday: number; oldestOpenAt: string | null };
  stations: { id: string; label: string; queued: number; preparing: number; oldestAt: string | null }[];
  inventory: { negative: number; low: number; incompleteCoverage: number };
  exceptions: { open: number; latest: { id: string; type: string; summary: string; orderId: string | null; createdAt: string }[] };
  integration: { connectionId: string; status: string; displayName: string; lastAppliedAt: string | null } | null;
  authority: { epoch: number; status: string | null };
}

export interface OrderList {
  orders: {
    id: string;
    displayReference: string;
    serviceType: string;
    tableRef: string | null;
    pickupRef: string | null;
    kitchenState: string;
    commercialState: string;
    placedAt: string;
    runs: number;
    /** How many of the runs are replacements. Absent from an older server, where every run after the first was one. */
    replacements?: number;
    openChanges: number;
    summary: string;
  }[];
  nextBefore: string | null;
}

export interface Attempt {
  id: string;
  portionNo: number;
  attemptNumber: number;
  current: boolean;
  state: string;
  itemName: string;
  recipe: { name: string | null; versionNumber: number | null } | null;
  consumed: boolean;
  remakeReason: string | null;
  canceledReason: string | null;
  tasks: { id: string; stationLabel: string; state: string; startedAt: string | null; startedBy: string | null; readyAt: string | null; readyBy: string | null }[];
  reservations: { ingredient: string; baseUnit: string; initialQuantity: string; state: string }[];
  movements: { id: string; ingredientId: string; ingredient: string; baseUnit: string; quantity: string; kind: string; onHandAfter: string; occurredAt: string; actor: string | null }[];
  dispositionRecord: { classification: string; reason: string | null } | null;
}

export interface OrderRun {
  id: string;
  generation: number;
  kind: string;
  state: string;
  reason: string | null;
  handedOffAt: string | null;
  /** From reaching the kitchen to handoff, or to now while still open. Null when it never got there. */
  seconds: number | null;
  late: boolean | null;
  attempts: Attempt[];
  openedAt: string | null;
  version: number;
  /** This person may close the ticket: it is late and still open. */
  canClose: boolean;
  /** How a manager closed it, when it was never finished on a screen. */
  closedOutcome: 'cooked' | 'not_cooked' | null;
  closedBy: string | null;
}

export interface OrderDetail {
  order: {
    id: string;
    displayReference: string;
    externalOrderId: string;
    serviceType: string;
    tableRef: string | null;
    pickupRef: string | null;
    kitchenState: string;
    commercialState: string;
    paymentState: string;
    placedAt: string;
    revisionNo: number;
    version: number;
    recoveryRequired: boolean;
  };
  lines: { id: string; name: string; orderedQuantity: string; releasedQuantity: string; canceled: boolean; modifiers: { name: string | null }[] | null; note: string | null; blockedReason: string | null }[];
  runs: OrderRun[];
  changes: { id: string; summary: string; decisions: { decision: string; reason: string; actor: string | null }[] }[];
  handoffs: { id: string; generation: number; kind?: string; committedAt: string; actor: string | null }[];
  timeline: { at: string; kind: string; text: string; actor: string | null; refId: string | null }[];
}

export interface DailyReview {
  serviceDay: string;
  isToday: boolean;
  window: { timezone: string; cutoff: string };
  kitchen: { orders: number; canceledOrders: number; handoffs: number; replacementRuns: number; remakes: number; portionsStarted: number; averagePrepSeconds: number | null };
  exceptions: { opened: number; stillOpen: number };
  usage: { ingredientId: string; name: string; baseUnit: string; consumed: string; received: string; spoiled: string; adjusted: string }[];
  preparedFood: { dispositions: { classification: string; portions: number }[]; unclassified: number };
}

export interface Member {
  membershipId: string;
  displayName: string;
  /** Null when only kitchen and pass staff may be managed. */
  email: string | null;
  role: string;
  hasPin: boolean;
  permissions: string[] | null;
  stationIds: string[] | null;
  reason: string | null;
  expiresAt: string | null;
  expired: boolean;
  isYou: boolean;
  canSetPin: boolean;
  canRemove: boolean;
  /** Only for the owner, and only for someone who signs in with a password. */
  canResetPassword: boolean;
}

export interface Invitation {
  id: string;
  displayName: string;
  email: string;
  role: string;
  expiresAt: string;
  reason: string | null;
  createdBy: string;
}

export interface Team {
  /** False for a manager who looks after the kitchen and pass staff only: their PINs, and removing them. */
  canManageAll: boolean;
  members: Member[];
  invitations: Invitation[];
  /** What the signed-in person may grant for each role. The server decides. */
  roles: { role: string; defaults: string[]; allowed: string[] }[];
  stations: StationRef[];
}

export interface Device {
  id: string;
  label: string;
  mode: string;
  stationIds: string[];
  status: string;
  enrolledAt: string;
  enrolledBy: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  unlockedBy: string | null;
}

export interface DeviceList {
  devices: Device[];
  pendingEnrollments: { id: string; label: string; mode: string; expiresAt: string }[];
  stations: StationRef[];
}

export interface Connection {
  id: string;
  /** 'simulated' is the practice POS. */
  provider: string;
  displayName: string;
  status: string;
  externalLocationId: string | null;
  externalLocationName: string | null;
  lastEventAt: string | null;
  lastAppliedAt: string | null;
  lastReconciledAt: string | null;
  lastError: string | null;
}

export interface IntegrationStatus {
  connection: Connection | null;
  capabilities: { displayName: string; supportLevel: string; fulfillmentWriteBack: boolean; limitations: string[] } | null;
  intake: { applied: number; duplicate: number; stale: number; failed: number; pending: number } | null;
  recentEvents: { id: string; eventType: string; externalOrderId: string | null; state: string; outcome: string | null; receivedAt: string }[];
  failedWork: { id: string; type: string; state: string; attempts: number; maxAttempts: number; lastError: string | null }[];
}

export interface ProviderLocations {
  locations: { externalLocationId: string; name: string }[];
}

export interface ExceptionItem {
  id: string;
  type: string;
  summary: string;
  orderId: string | null;
  orderReference: string | null;
  sourceType: string | null;
  sourceId: string | null;
  /** How far the POS work it is about has come. Only `succeeded` says the kitchen has it. */
  jobState: string | null;
  /** The dish it is about. An item with a name and no `menuItemId` is not in the menu yet. */
  itemName: string | null;
  menuItemId: string | null;
  recipeId: string | null;
  status: string;
  resolution: string | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface AuditLog {
  events: { id: string; action: string; actor: string; device: string | null; reason: string | null; at: string }[];
  nextBefore: string | null;
}

export interface RecoveryStatus {
  case: { id: string; status: string; openedAt: string } | null;
  orders: { id: string; displayReference: string; kitchenState: string }[];
  balances: { ingredientId: string; name: string; baseUnit: string; onHand: string }[];
  decisions?: { subjectType: string; decision: string; note: string; actor: string | null; at: string }[];
}

export interface SimLine {
  uid: string;
  title: string;
  qty: string;
  fired_qty: string;
  hold: { type: string };
  mods: { id?: string; title?: string }[];
  voided: boolean;
}
export interface SimOrder {
  id: string;
  rev: number;
  ticket: string;
  status: string;
  payment: string;
  items: SimLine[];
}
export interface SimState {
  deliveryMode: string;
  credentialsValid: boolean;
  catalog: { items: { id: string; title: string }[]; modifiers: { id: string; title: string }[] };
  orders: SimOrder[];
  events: { id: string; summary: string; status: string; attempts: number; lastResponse: string | null }[];
}

/** Where a person is signed in. Kitchen devices are paired with the restaurant and are not among them. */
export interface SignIns {
  sessions: { id: string; deviceLabel: string | null; current: boolean; signedInAt: string; lastActiveAt: string; expiresAt: string; trusted: boolean }[];
}

/** What deleting the account would touch. The demo is not listed: it goes with the account. */
export interface Deletion {
  restaurants: { businessId: string; name: string; role: string; openTickets: number; pairedDevices: number; locations: number; canHandTo: { membershipId: string; displayName: string }[] }[];
  hasPassword: boolean;
  emailConfirmed: boolean;
}

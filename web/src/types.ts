// The shapes the server sends. They mirror ios/Relay/Core/Models.swift and the recorded
// responses in contracts/fixtures, which the tests in this folder decode.

export interface Meta {
  apiVersion: number;
  environment: { name: string; label: string; synthetic: boolean };
  provider: { name: string; label: string; real: boolean };
}

export interface DeviceContext {
  device: { id: string; label: string; mode: string; locationId: string; stationIds: string[]; status: string };
  businessName: string;
  locationName: string;
  stations: { id: string; label: string }[];
  staff: { membershipId: string; displayName: string; role: string }[];
  canUnpair: { membershipId: string; displayName: string; role: string }[];
}

export interface SessionLocation {
  id: string;
  name: string;
  timezone: string;
  permissions: string[];
  stationIds: string[];
}

export interface SessionOverview {
  /**
   * `recoveryCodeCreatedAt`: when the owner's way back in without the password was made, and whether they
   * said that it is written down. Both are null on a shared device; the second one also for somebody who
   * cannot have a code, such as a manager. `emailConfirmed` (a code sent there has come back) and
   * `hasPassword` are null on a shared device too.
   */
  user: { id: string; displayName: string; email?: string; recoveryCodeCreatedAt?: string | null; recoveryCodeSaved?: boolean | null; emailConfirmed?: boolean | null; hasPassword?: boolean | null };
  sessionKind: string;
  device: { id: string; label: string; mode: string; locationId: string; stationIds: string[] } | null;
  businesses: { id: string; name: string; role: string; demo?: boolean; locations: SessionLocation[] }[];
  /** Cooks or works the pass somewhere, which is done on a paired kitchen screen. Absent from an older server. */
  kitchenStaff?: boolean;
  environment: { name: string; label: string; synthetic: boolean };
  idleLockSeconds: number;
  /** This kitchen screen was left alone: it shows its tickets, and the next step asks for a PIN. */
  pinRequired?: boolean;
}

export interface Modifier {
  name: string;
  quantity: string;
}

export interface Task {
  id: string;
  stationId: string;
  stationLabel: string;
  state: string;
  mine: boolean;
  /** Until when, by the server's clock, the person reading may take this Start back. */
  undoStartUntil?: string | null;
  /** The same for Ready, which goes back with kitchen.recallTask. */
  undoReadyUntil?: string | null;
}

export interface Portion {
  attemptId: string;
  orderLineId: string;
  portionNo: number;
  version: number;
  state: string;
  quantity: string;
  itemName: string;
  variationName: string | null;
  modifiers: Modifier[];
  note: string | null;
  isRemake: boolean;
  remakeReason: string | null;
  hasOpenChange: boolean;
  tasks: Task[];
  /** What the order asks for now, when this portion is or was made another way. */
  orderNow?: { itemName: string; modifiers: Modifier[]; note: string | null } | null;
}

/** One line of an order that is not as it was when its food left the kitchen. */
export interface LateLine {
  orderLineId: string;
  itemName: string;
  /** added, changed, more, fewer or removed */
  change: string;
  quantity: string;
  leftKitchen: string;
  modifiers: Modifier[];
  note: string | null;
}

export interface Change {
  id: string;
  kind: string;
  summary: string;
  itemName?: string | null;
  newModifiers?: Modifier[] | null;
  newNote?: string | null;
  /** After the food left the kitchen. An older server sends none. */
  lines?: LateLine[] | null;
  attemptId: string | null;
  orderLineId: string | null;
  allowedDecisions: string[];
}

export interface Run {
  id: string;
  generation: number;
  kind: string;
  state: string;
  version: number;
  reason: string | null;
  /** Until when, by the server's clock, the person reading may take their Hand off back. */
  undoHandoffUntil?: string | null;
}

export interface BoardOrder {
  id: string;
  displayReference: string;
  serviceType: string;
  tableRef: string | null;
  pickupRef: string | null;
  version: number;
  firstReleasedAt: string | null;
  run: Run | null;
  readiness: string;
  recoveryRequired?: boolean | null;
  changes: Change[];
  portions: Portion[];
  heldLines: { orderLineId: string; name: string; heldQuantity: string; hold: string; scheduledFor: string | null }[];
  blockedLines: { orderLineId: string; name: string; reason: string; quantity: string }[];
  handoffs: { generation: number; kind: string; committedAt: string; by: string | null; closedByManager?: boolean }[];
}

export interface Board {
  cursor: string;
  serverTime: string;
  /** Minutes a ticket may take before it counts as late. */
  targetTicketMinutes?: number;
  wholeKitchen: boolean;
  /** This kitchen screen was left alone. Always false for someone signed in with a password. */
  pinRequired?: boolean;
  stations: { id: string; label: string }[];
  orders: BoardOrder[];
}

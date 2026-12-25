// Versioned provider adapter contract. Provider payloads never become the internal model:
// adapters translate them into these canonical objects and state their real capabilities.
import { type Static, Type } from '@sinclair/typebox';

export const PROVIDER_INTERFACE_VERSION = 1;

const Qty = Type.String({ pattern: '^\\d{1,12}(\\.\\d{1,6})?$' });

export const CanonicalModifier = Type.Object({
  externalModifierId: Type.String({ minLength: 1, maxLength: 120 }),
  name: Type.String({ maxLength: 200 }),
  quantity: Qty,
});

export const CanonicalLine = Type.Object({
  externalLineId: Type.String({ minLength: 1, maxLength: 120 }),
  externalItemId: Type.String({ minLength: 1, maxLength: 120 }),
  externalVariationId: Type.Optional(Type.String({ maxLength: 120 })),
  name: Type.String({ minLength: 1, maxLength: 200 }),
  quantity: Qty,
  /** Quantity the provider has released to the kitchen. Never inferred from payment or time. */
  releasedQuantity: Qty,
  hold: Type.Union([Type.Literal('none'), Type.Literal('held'), Type.Literal('scheduled')]),
  scheduledFor: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  canceled: Type.Boolean(),
  modifiers: Type.Array(CanonicalModifier, { maxItems: 50 }),
  /** Absent = provider did not send the field (keep what we have). null = explicitly cleared. */
  note: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
});

export const CanonicalOrderSnapshot = Type.Object({
  schemaVersion: Type.Literal(1),
  externalMerchantId: Type.String(),
  externalLocationId: Type.String(),
  externalOrderId: Type.String({ minLength: 1, maxLength: 120 }),
  /** Monotonic provider revision. Ordering never comes from delivery time. */
  revision: Type.Integer({ minimum: 1 }),
  displayReference: Type.String({ minLength: 1, maxLength: 40 }),
  serviceType: Type.Union([Type.Literal('dine_in'), Type.Literal('takeout'), Type.Literal('delivery')]),
  tableRef: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Null()])),
  pickupRef: Type.Optional(Type.Union([Type.String({ maxLength: 40 }), Type.Null()])),
  commercialState: Type.Union([Type.Literal('open'), Type.Literal('completed'), Type.Literal('canceled')]),
  paymentState: Type.Union([Type.Literal('unpaid'), Type.Literal('paid'), Type.Literal('partially_refunded'), Type.Literal('refunded')]),
  placedAt: Type.String(),
  updatedAt: Type.String(),
  lines: Type.Array(CanonicalLine, { maxItems: 200 }),
  warnings: Type.Array(Type.String(), { maxItems: 20 }),
});
export type CanonicalOrderSnapshot = Static<typeof CanonicalOrderSnapshot>;
export type CanonicalLine = Static<typeof CanonicalLine>;

export interface ProviderCapabilities {
  provider: string;
  displayName: string;
  interfaceVersion: number;
  /** How far this adapter has actually been proven. A fixture adapter proves internal behavior only. */
  supportLevel: 'simulated' | 'supported' | 'limited' | 'unsupported';
  releaseSemantics: 'explicit_released_quantity' | 'none';
  revisionMode: 'monotonic' | 'snapshot_only';
  stableLineIdentity: boolean;
  modifiers: boolean;
  holdAndSchedule: boolean;
  reconciliation: 'cursor' | 'none';
  webhookVerification: 'hmac_sha256_raw_body' | 'none';
  menuImport: boolean;
  fulfillmentWriteBack: false;
  availabilityWriteBack: false;
  localFeed: false;
  limitations: string[];
}

export interface RawWebhookRequest {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

export interface VerifiedProviderEvent {
  providerEventId: string;
  eventType: string;
  externalMerchantId: string;
  externalLocationId: string;
  externalOrderId: string | null;
  /** The provider's own payload for the order at the event's revision (already authenticated). */
  payload: unknown;
}

export interface ScopedConnection {
  connectionId: string;
  externalMerchantId: string;
  externalLocationId: string | null;
  /** Resolved from the secret store just before the call; never logged or returned. */
  credentials: { apiKey: string };
}

export interface ProviderMenuSnapshot {
  revision: string;
  /** `category` is the provider's own menu section for the item, when it has one. */
  items: Array<{ externalItemId: string; externalVariationId: string; name: string; variationName: string | null; quantityKind: 'count' | 'weighed'; category?: string | null }>;
  modifiers: Array<{ externalModifierId: string; name: string; groupName: string | null }>;
}

export interface OrderChangePage {
  orders: CanonicalOrderSnapshot[];
  nextCursor: string;
  hasMore: boolean;
}

export class ProviderAuthError extends Error {}
export class ProviderUnavailableError extends Error {}
export class WebhookRejected extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`webhook rejected: ${reason}`);
    this.reason = reason;
  }
}

export interface PosAdapter {
  capabilities(): ProviderCapabilities;
  /** Authenticate the untouched request bytes. Throws WebhookRejected. No network calls. */
  verifyWebhook(req: RawWebhookRequest, signingSecret: string): VerifiedProviderEvent;
  normalizeOrder(providerOrder: unknown): CanonicalOrderSnapshot;
  fetchOrder(conn: ScopedConnection, externalOrderId: string): Promise<CanonicalOrderSnapshot | null>;
  listChangedOrders(conn: ScopedConnection, cursor: string): Promise<OrderChangePage>;
  fetchMenu(conn: ScopedConnection): Promise<ProviderMenuSnapshot>;
  listLocations(conn: ScopedConnection): Promise<Array<{ externalLocationId: string; name: string }>>;
  /** Unsupported operations are absent rather than returning fabricated success. */
  writeFulfillment?: undefined;
  writeAvailability?: undefined;
}

// Adapter for the deterministic Simulated POS. It speaks the simulator's own HTTP API and payload
// shape and translates them to canonical objects — the same boundary a real provider will use.
// It proves RELAY's internal behavior only; it is not evidence of any real provider's semantics.
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type CanonicalOrderSnapshot,
  type OrderChangePage,
  type PosAdapter,
  PROVIDER_INTERFACE_VERSION,
  ProviderAuthError,
  type ProviderCapabilities,
  type ProviderMenuSnapshot,
  ProviderUnavailableError,
  type RawWebhookRequest,
  type ScopedConnection,
  type VerifiedProviderEvent,
  WebhookRejected,
} from '../contracts/provider.ts';

/** The simulator's wire format (deliberately not the canonical shape). */
export interface SimOrder {
  id: string;
  merchant: string;
  location: string;
  rev: number;
  ticket: string;
  channel: 'DINE_IN' | 'TAKEOUT' | 'DELIVERY';
  table?: string | null;
  pickup_name?: string | null;
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  payment: 'UNPAID' | 'PAID' | 'PARTIAL_REFUND' | 'REFUNDED';
  opened_at: string;
  updated_at: string;
  items: Array<{
    uid: string;
    catalog_id: string;
    variation_id?: string;
    title: string;
    qty: string;
    fired_qty: string;
    hold: { type: 'NONE' | 'HOLD' | 'SCHEDULED'; fire_at?: string | null };
    voided: boolean;
    mods: Array<{ id: string; title: string; qty: string }>;
    note?: string | null;
  }>;
}

const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

export function signSimWebhook(secret: string, timestamp: string, rawBody: Buffer | string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex')}`;
}

function header(h: RawWebhookRequest['headers'], name: string): string {
  const v = h[name];
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

const QTY = /^\d{1,12}(\.\d{1,6})?$/;

function qty(v: unknown, field: string): string {
  if (typeof v !== 'string' || !QTY.test(v)) throw new Error(`simulated provider sent an invalid ${field}`);
  return v;
}

export class SimulatedPosAdapter implements PosAdapter {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
  }

  capabilities(): ProviderCapabilities {
    return {
      provider: 'simulated',
      displayName: 'Simulated POS',
      interfaceVersion: PROVIDER_INTERFACE_VERSION,
      supportLevel: 'simulated',
      releaseSemantics: 'explicit_released_quantity',
      revisionMode: 'monotonic',
      stableLineIdentity: true,
      modifiers: true,
      holdAndSchedule: true,
      reconciliation: 'cursor',
      webhookVerification: 'hmac_sha256_raw_body',
      menuImport: true,
      fulfillmentWriteBack: false,
      availabilityWriteBack: false,
      localFeed: false,
      limitations: [
        'Synthetic provider for development and verification only.',
        'Proves RELAY intake, kitchen and stock behavior; says nothing about a real POS.',
        'No payments, taxes, discounts, customer data or write-back.',
      ],
    };
  }

  verifyWebhook(req: RawWebhookRequest, signingSecret: string): VerifiedProviderEvent {
    const timestamp = header(req.headers, 'x-sim-timestamp');
    const signature = header(req.headers, 'x-sim-signature');
    if (!timestamp || !signature) throw new WebhookRejected('missing_signature');
    const age = Math.abs(Date.now() - Number(timestamp));
    if (!Number.isFinite(age) || age > SIGNATURE_WINDOW_MS) throw new WebhookRejected('stale_timestamp');
    // The signature covers the exact bytes received, before any parsing.
    const expected = Buffer.from(signSimWebhook(signingSecret, timestamp, req.rawBody));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new WebhookRejected('bad_signature');
    let body: any;
    try {
      body = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      throw new WebhookRejected('invalid_json');
    }
    if (typeof body?.event_id !== 'string' || typeof body?.type !== 'string' || typeof body?.merchant !== 'string' || typeof body?.location !== 'string') {
      throw new WebhookRejected('invalid_envelope');
    }
    return {
      providerEventId: body.event_id,
      eventType: body.type,
      externalMerchantId: body.merchant,
      externalLocationId: body.location,
      externalOrderId: typeof body.order?.id === 'string' ? body.order.id : null,
      payload: body.order ?? null,
    };
  }

  normalizeOrder(providerOrder: unknown): CanonicalOrderSnapshot {
    const o = providerOrder as SimOrder;
    if (!o || typeof o.id !== 'string' || !Number.isInteger(o.rev) || !Array.isArray(o.items)) throw new Error('simulated provider sent an unreadable order');
    const warnings: string[] = [];
    const serviceType = { DINE_IN: 'dine_in', TAKEOUT: 'takeout', DELIVERY: 'delivery' }[o.channel] as CanonicalOrderSnapshot['serviceType'] | undefined;
    if (!serviceType) throw new Error(`simulated provider sent an unknown channel "${o.channel}"`);
    const commercialState = { OPEN: 'open', CLOSED: 'completed', CANCELLED: 'canceled' }[o.status] as CanonicalOrderSnapshot['commercialState'] | undefined;
    const paymentState = { UNPAID: 'unpaid', PAID: 'paid', PARTIAL_REFUND: 'partially_refunded', REFUNDED: 'refunded' }[o.payment] as
      | CanonicalOrderSnapshot['paymentState']
      | undefined;
    if (!commercialState || !paymentState) throw new Error('simulated provider sent an unknown order or payment status');
    const snap: CanonicalOrderSnapshot = {
      schemaVersion: 1,
      externalMerchantId: o.merchant,
      externalLocationId: o.location,
      externalOrderId: o.id,
      revision: o.rev,
      // References are opaque text: leading zeros and formatting are preserved exactly.
      displayReference: String(o.ticket),
      serviceType,
      commercialState,
      paymentState,
      placedAt: o.opened_at,
      updatedAt: o.updated_at,
      lines: o.items.map((i) => {
        const line: CanonicalOrderSnapshot['lines'][number] = {
          externalLineId: i.uid,
          externalItemId: i.catalog_id,
          externalVariationId: i.variation_id ?? '',
          name: i.title,
          quantity: qty(i.qty, 'quantity'),
          releasedQuantity: qty(i.fired_qty, 'fired quantity'),
          hold: ({ NONE: 'none', HOLD: 'held', SCHEDULED: 'scheduled' } as const)[i.hold?.type ?? 'NONE'] ?? 'none',
          scheduledFor: i.hold?.fire_at ?? null,
          canceled: i.voided === true,
          modifiers: (i.mods ?? []).map((m) => ({ externalModifierId: m.id, name: m.title, quantity: qty(m.qty, 'modifier quantity') })),
        };
        // Missing and explicitly cleared notes stay distinct.
        if ('note' in i) line.note = i.note ?? null;
        return line;
      }),
      warnings,
    };
    if ('table' in o) snap.tableRef = o.table ?? null;
    if ('pickup_name' in o) snap.pickupRef = o.pickup_name ?? null;
    return snap;
  }

  private async get(conn: ScopedConnection, path: string): Promise<any> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/provider/v1${path}`, {
        headers: { authorization: `Bearer ${conn.credentials.apiKey}`, 'x-sim-merchant': conn.externalMerchantId },
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      throw new ProviderUnavailableError(`Simulated POS is unreachable: ${(e as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new ProviderAuthError('The Simulated POS rejected these credentials.');
    if (res.status === 404) return null;
    if (!res.ok) throw new ProviderUnavailableError(`Simulated POS answered ${res.status}.`);
    return res.json();
  }

  async fetchOrder(conn: ScopedConnection, externalOrderId: string): Promise<CanonicalOrderSnapshot | null> {
    const o = await this.get(conn, `/orders/${encodeURIComponent(externalOrderId)}`);
    return o ? this.normalizeOrder(o) : null;
  }

  async listChangedOrders(conn: ScopedConnection, cursor: string): Promise<OrderChangePage> {
    const loc = conn.externalLocationId ? `&location=${encodeURIComponent(conn.externalLocationId)}` : '';
    const page = await this.get(conn, `/orders?cursor=${encodeURIComponent(cursor)}&limit=50${loc}`);
    if (!page) throw new ProviderUnavailableError('Simulated POS did not return an order page.');
    return { orders: (page.orders as unknown[]).map((o) => this.normalizeOrder(o)), nextCursor: String(page.next_cursor), hasMore: page.has_more === true };
  }

  async fetchMenu(conn: ScopedConnection): Promise<ProviderMenuSnapshot> {
    const c = await this.get(conn, '/catalog');
    if (!c) throw new ProviderUnavailableError('Simulated POS did not return a catalog.');
    return {
      revision: String(c.revision),
      items: (c.items as any[]).map((i) => ({
        externalItemId: i.id,
        externalVariationId: i.variation_id ?? '',
        name: i.title,
        variationName: i.variation_title ?? null,
        quantityKind: i.sold_by === 'WEIGHT' ? 'weighed' : 'count',
        category: typeof i.category === 'string' && i.category.trim() ? i.category.trim().slice(0, 120) : null,
      })),
      modifiers: (c.modifiers as any[]).map((m) => ({ externalModifierId: m.id, name: m.title, groupName: m.group ?? null })),
    };
  }

  async listLocations(conn: ScopedConnection): Promise<Array<{ externalLocationId: string; name: string }>> {
    const r = await this.get(conn, '/locations');
    if (!r) throw new ProviderUnavailableError('Simulated POS did not return locations.');
    return (r.locations as any[]).map((l) => ({ externalLocationId: l.id, name: l.name }));
  }
}

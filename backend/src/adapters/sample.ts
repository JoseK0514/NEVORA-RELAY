// Sample orders for the demo restaurant. There is no provider behind this adapter: no network, no
// credentials and no webhook. A sample order is written to the same inbox a POS delivery is written
// to, so from there on the demo restaurant runs the same code a real kitchen does.
import {
  type CanonicalOrderSnapshot,
  type OrderChangePage,
  type PosAdapter,
  PROVIDER_INTERFACE_VERSION,
  type ProviderCapabilities,
  type ProviderMenuSnapshot,
  type VerifiedProviderEvent,
  WebhookRejected,
} from '../contracts/provider.ts';

export const SAMPLE_LOCATION = { externalLocationId: 'sample_kitchen', name: 'Sample orders' };

const item = (externalItemId: string, name: string, category: string) => ({
  externalItemId,
  externalVariationId: '',
  name,
  variationName: null,
  quantityKind: 'count' as const,
  category,
});

export const SAMPLE_MENU: ProviderMenuSnapshot = {
  revision: 'sample-1',
  items: [
    item('smp_burger', 'Burger', 'Mains'),
    item('smp_chicken', 'Chicken sandwich', 'Mains'),
    item('smp_salad', 'Caesar salad', 'Mains'),
    item('smp_fries', 'Fries', 'Sides'),
    item('smp_rings', 'Onion rings', 'Sides'),
    item('smp_soda', 'Soda', 'Drinks'),
  ],
  modifiers: [
    { externalModifierId: 'smp_cheese', name: 'Add cheese', groupName: 'Extras' },
    { externalModifierId: 'smp_patty', name: 'Extra patty', groupName: 'Extras' },
    { externalModifierId: 'smp_no_bun', name: 'No bun', groupName: 'Changes' },
    { externalModifierId: 'smp_well_done', name: 'Well done', groupName: 'Cooking' },
  ],
};

interface SampleLine {
  item: string;
  qty: number;
  mods?: string[];
  note?: string;
}
interface SampleOrder {
  service: CanonicalOrderSnapshot['serviceType'];
  table?: string;
  pickup?: string;
  lines: SampleLine[];
}

/** Sent in this order and then again from the top, so a practice session can be repeated exactly. */
export const SAMPLE_ORDERS: SampleOrder[] = [
  {
    service: 'dine_in',
    table: '4',
    lines: [
      { item: 'smp_burger', qty: 2 },
      { item: 'smp_fries', qty: 1 },
    ],
  },
  {
    service: 'takeout',
    pickup: 'Sample guest',
    lines: [
      { item: 'smp_chicken', qty: 1 },
      { item: 'smp_rings', qty: 1 },
      { item: 'smp_soda', qty: 1 },
    ],
  },
  {
    service: 'dine_in',
    table: '7',
    lines: [
      { item: 'smp_burger', qty: 1, mods: ['smp_cheese'], note: 'No onions' },
      { item: 'smp_salad', qty: 1 },
    ],
  },
  {
    service: 'dine_in',
    table: '2',
    lines: [
      { item: 'smp_salad', qty: 2, note: 'Dressing on the side' },
      { item: 'smp_soda', qty: 2 },
    ],
  },
  {
    service: 'delivery',
    pickup: 'Sample driver',
    lines: [
      { item: 'smp_burger', qty: 1, mods: ['smp_patty', 'smp_well_done'] },
      { item: 'smp_fries', qty: 2 },
    ],
  },
  {
    service: 'dine_in',
    table: '11',
    lines: [
      { item: 'smp_chicken', qty: 2 },
      { item: 'smp_burger', qty: 1, mods: ['smp_no_bun'] },
      { item: 'smp_rings', qty: 1 },
    ],
  },
];

/** The nth sample order (counting from 1) for one demo restaurant. */
export function sampleOrder(merchantId: string, n: number, at: string): CanonicalOrderSnapshot {
  const o = SAMPLE_ORDERS[(n - 1) % SAMPLE_ORDERS.length] as SampleOrder;
  return {
    schemaVersion: 1,
    externalMerchantId: merchantId,
    externalLocationId: SAMPLE_LOCATION.externalLocationId,
    externalOrderId: `sample_${n}`,
    revision: 1,
    displayReference: String(100 + n),
    serviceType: o.service,
    ...(o.table ? { tableRef: o.table } : {}),
    ...(o.pickup ? { pickupRef: o.pickup } : {}),
    commercialState: 'open',
    paymentState: 'unpaid',
    placedAt: at,
    updatedAt: at,
    lines: o.lines.map((l, i) => ({
      externalLineId: `line_${i + 1}`,
      externalItemId: l.item,
      externalVariationId: '',
      name: SAMPLE_MENU.items.find((m) => m.externalItemId === l.item)?.name ?? l.item,
      quantity: String(l.qty),
      releasedQuantity: String(l.qty),
      hold: 'none' as const,
      canceled: false,
      modifiers: (l.mods ?? []).map((id) => ({
        externalModifierId: id,
        name: SAMPLE_MENU.modifiers.find((m) => m.externalModifierId === id)?.name ?? id,
        quantity: '1',
      })),
      ...(l.note ? { note: l.note } : {}),
    })),
    warnings: [],
  };
}

export class SampleOrdersAdapter implements PosAdapter {
  capabilities(): ProviderCapabilities {
    return {
      provider: 'sample',
      displayName: 'Sample orders',
      interfaceVersion: PROVIDER_INTERFACE_VERSION,
      supportLevel: 'simulated',
      releaseSemantics: 'explicit_released_quantity',
      revisionMode: 'monotonic',
      stableLineIdentity: true,
      modifiers: true,
      holdAndSchedule: false,
      reconciliation: 'none',
      webhookVerification: 'none',
      menuImport: true,
      fulfillmentWriteBack: false,
      availabilityWriteBack: false,
      localFeed: false,
      limitations: ['Sample orders for the demo restaurant only. No POS is connected.'],
    };
  }

  /** Sample orders never arrive from outside, so anything posted to this connection is refused. */
  verifyWebhook(): VerifiedProviderEvent {
    throw new WebhookRejected('no_external_deliveries');
  }

  normalizeOrder(order: unknown): CanonicalOrderSnapshot {
    return order as CanonicalOrderSnapshot;
  }

  async fetchOrder(): Promise<null> {
    return null;
  }

  async listChangedOrders(_conn: unknown, cursor: string): Promise<OrderChangePage> {
    return { orders: [], nextCursor: cursor, hasMore: false };
  }

  async fetchMenu(): Promise<ProviderMenuSnapshot> {
    return SAMPLE_MENU;
  }

  async listLocations(): Promise<Array<{ externalLocationId: string; name: string }>> {
    return [SAMPLE_LOCATION];
  }
}

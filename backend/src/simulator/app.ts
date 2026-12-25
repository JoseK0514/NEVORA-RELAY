// The Simulated POS: a separate, deterministic synthetic provider with its own state, its own
// provider API and signed webhooks. It never touches RELAY tables — orders reach RELAY only through
// the same ingress, inbox, worker, adapter and reconciliation path a real provider would use.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import pg from 'pg';
import { type SimOrder, signSimWebhook } from '../adapters/simulated.ts';

export interface SimulatorOptions {
  databaseUrl: string;
  controlToken: string;
  /** Automatic redelivery of failed events and scheduled releases. Tests drive these explicitly. */
  background?: boolean;
  now?: () => Date;
}

export interface Simulator {
  app: FastifyInstance;
  /** Release scheduled items that are due and retry failed deliveries. */
  tick(): Promise<{ fired: number; delivered: number }>;
  close(): Promise<void>;
}

const QTY = /^\d{1,12}(\.\d{1,6})?$/;
const num = (s: string) => Number(s);
const fmt = (n: number) => String(Number(n.toFixed(6)));

class SimError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_ITEMS: Array<{ id: string; title: string; sold_by: string; category?: string }> = [
  { id: 'itm_burger', title: 'Burger', sold_by: 'UNIT', category: 'Mains' },
  { id: 'itm_fries', title: 'Fries', sold_by: 'UNIT', category: 'Sides' },
  { id: 'itm_salad', title: 'House salad', sold_by: 'UNIT', category: 'Sides' },
  { id: 'itm_brisket', title: 'Brisket by weight', sold_by: 'WEIGHT', category: 'Mains' },
  { id: 'itm_soda', title: 'Soda', sold_by: 'UNIT', category: 'Drinks' },
  { id: 'itm_special', title: 'Chef special', sold_by: 'UNIT' },
];
const DEFAULT_MODS = [
  { id: 'mod_cheese', title: 'Add cheese', grp: 'Burger extras' },
  { id: 'mod_extra_patty', title: 'Extra patty', grp: 'Burger extras' },
  { id: 'mod_no_bun', title: 'No bun', grp: 'Burger extras' },
  { id: 'mod_well_done', title: 'Well done', grp: 'Cooking' },
  { id: 'mod_gluten_free', title: 'Gluten-free bun', grp: 'Burger extras' },
];

export async function buildSimulator(opts: SimulatorOptions): Promise<Simulator> {
  const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 4 });
  const now = opts.now ?? (() => new Date());
  const q = async <T = any>(text: string, params?: unknown[]): Promise<T[]> => (await pool.query(text, params as any[])).rows as T[];

  await q(`CREATE TABLE IF NOT EXISTS simpos.merchants (
    id text PRIMARY KEY, name text NOT NULL, api_key text NOT NULL, signing_secret text NOT NULL, webhook_url text,
    delivery_mode text NOT NULL DEFAULT 'auto', credentials_valid boolean NOT NULL DEFAULT true,
    order_counter integer NOT NULL DEFAULT 0, event_counter integer NOT NULL DEFAULT 0, catalog_revision integer NOT NULL DEFAULT 1)`);
  await q('CREATE TABLE IF NOT EXISTS simpos.locations (merchant_id text NOT NULL, id text NOT NULL, name text NOT NULL, PRIMARY KEY (merchant_id, id))');
  await q(`CREATE TABLE IF NOT EXISTS simpos.catalog_items (merchant_id text NOT NULL, id text NOT NULL, variation_id text NOT NULL DEFAULT '', title text NOT NULL,
    variation_title text, sold_by text NOT NULL DEFAULT 'UNIT', PRIMARY KEY (merchant_id, id, variation_id))`);
  // Simulator databases made before menu categories existed get the column and the sample categories.
  await q('ALTER TABLE simpos.catalog_items ADD COLUMN IF NOT EXISTS category text');
  for (const i of DEFAULT_ITEMS) {
    if (i.category) await q(`UPDATE simpos.catalog_items SET category = $2 WHERE id = $1 AND variation_id = '' AND category IS NULL AND title = $3`, [i.id, i.category, i.title]);
  }
  await q('CREATE TABLE IF NOT EXISTS simpos.catalog_modifiers (merchant_id text NOT NULL, id text NOT NULL, title text NOT NULL, grp text, PRIMARY KEY (merchant_id, id))');
  await q('CREATE SEQUENCE IF NOT EXISTS simpos.change_seq');
  await q(`CREATE TABLE IF NOT EXISTS simpos.orders (merchant_id text NOT NULL, id text NOT NULL, location_id text NOT NULL, rev integer NOT NULL, doc jsonb NOT NULL,
    change_seq bigint NOT NULL, PRIMARY KEY (merchant_id, id))`);
  await q(`CREATE TABLE IF NOT EXISTS simpos.events (merchant_id text NOT NULL, id text NOT NULL, order_id text NOT NULL, rev integer NOT NULL, summary text NOT NULL, body text NOT NULL,
    seq bigserial, status text NOT NULL, attempts integer NOT NULL DEFAULT 0, last_response text, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (merchant_id, id))`);

  const merchantById = async (id: string) => {
    const [m] = await q('SELECT * FROM simpos.merchants WHERE id = $1', [id]);
    if (!m) throw new SimError(404, 'merchant not found');
    return m;
  };

  async function deliver(merchantId: string, eventId: string): Promise<boolean> {
    const m = await merchantById(merchantId);
    const [e] = await q('SELECT * FROM simpos.events WHERE merchant_id = $1 AND id = $2', [merchantId, eventId]);
    if (!e) throw new SimError(404, 'event not found');
    if (!m.webhook_url) {
      await q(`UPDATE simpos.events SET status = 'failed', attempts = attempts + 1, last_response = 'no webhook registered' WHERE merchant_id = $1 AND id = $2`, [
        merchantId,
        eventId,
      ]);
      return false;
    }
    const timestamp = String(Date.now());
    let outcome = 'failed';
    let response = '';
    try {
      const res = await fetch(m.webhook_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sim-timestamp': timestamp, 'x-sim-signature': signSimWebhook(m.signing_secret, timestamp, e.body) },
        body: e.body,
        signal: AbortSignal.timeout(5000),
      });
      response = `HTTP ${res.status}`;
      if (res.ok) outcome = 'delivered';
    } catch (err) {
      response = `unreachable: ${(err as Error).message}`.slice(0, 200);
    }
    await q('UPDATE simpos.events SET status = $3, attempts = attempts + 1, last_response = $4 WHERE merchant_id = $1 AND id = $2', [merchantId, eventId, outcome, response]);
    return outcome === 'delivered';
  }

  /** Persist an order mutation as a new revision with its own event carrying the full snapshot. */
  async function commit(m: any, doc: SimOrder, summary: string, isNew: boolean): Promise<{ order: SimOrder; eventId: string; delivery: string }> {
    doc.rev = isNew ? 1 : doc.rev + 1;
    doc.updated_at = now().toISOString();
    const [c] = await q<{ n: number }>('UPDATE simpos.merchants SET event_counter = event_counter + 1 WHERE id = $1 RETURNING event_counter AS n', [m.id]);
    const eventId = `evt_${String(c!.n).padStart(6, '0')}`;
    const body = JSON.stringify({
      event_id: eventId,
      type: isNew ? 'order.created' : 'order.updated',
      merchant: m.id,
      location: doc.location,
      created_at: doc.updated_at,
      order: doc,
    });
    if (isNew) {
      await q(`INSERT INTO simpos.orders (merchant_id, id, location_id, rev, doc, change_seq) VALUES ($1,$2,$3,$4,$5, nextval('simpos.change_seq'))`, [
        m.id,
        doc.id,
        doc.location,
        doc.rev,
        JSON.stringify(doc),
      ]);
    } else {
      await q(`UPDATE simpos.orders SET rev = $3, doc = $4, change_seq = nextval('simpos.change_seq') WHERE merchant_id = $1 AND id = $2`, [
        m.id,
        doc.id,
        doc.rev,
        JSON.stringify(doc),
      ]);
    }
    const status = m.delivery_mode === 'auto' ? 'pending' : 'held';
    await q('INSERT INTO simpos.events (merchant_id, id, order_id, rev, summary, body, status) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      m.id,
      eventId,
      doc.id,
      doc.rev,
      summary,
      body,
      status,
    ]);
    let delivery = status;
    if (status === 'pending') delivery = (await deliver(m.id, eventId)) ? 'delivered' : 'failed';
    return { order: doc, eventId, delivery };
  }

  async function loadOrder(merchantId: string, orderId: string): Promise<SimOrder> {
    const [o] = await q('SELECT doc FROM simpos.orders WHERE merchant_id = $1 AND id = $2', [merchantId, orderId]);
    if (!o) throw new SimError(404, 'order not found');
    return o.doc as SimOrder;
  }

  async function buildItem(merchantId: string, uid: string, input: any): Promise<SimOrder['items'][number]> {
    const [c] = await q('SELECT * FROM simpos.catalog_items WHERE merchant_id = $1 AND id = $2 AND variation_id = $3', [merchantId, input.catalogId, input.variationId ?? '']);
    if (!c) throw new SimError(422, `unknown catalog item ${input.catalogId}`);
    const qty = String(input.qty ?? '1');
    if (!QTY.test(qty) || num(qty) <= 0) throw new SimError(422, 'invalid quantity');
    if (c.sold_by !== 'WEIGHT' && !Number.isInteger(num(qty))) throw new SimError(422, `${c.title} is sold by the unit`);
    const mods: SimOrder['items'][number]['mods'] = [];
    for (const mod of input.mods ?? []) {
      const [cm] = await q('SELECT * FROM simpos.catalog_modifiers WHERE merchant_id = $1 AND id = $2', [merchantId, mod.id]);
      if (!cm) throw new SimError(422, `unknown modifier ${mod.id}`);
      mods.push({ id: cm.id, title: cm.title, qty: String(mod.qty ?? '1') });
    }
    const hold = (input.hold ?? 'NONE') as 'NONE' | 'HOLD' | 'SCHEDULED';
    const item: SimOrder['items'][number] = {
      uid,
      catalog_id: c.id,
      variation_id: c.variation_id,
      title: c.title,
      qty,
      fired_qty: hold === 'NONE' ? qty : '0',
      hold: { type: hold, fire_at: hold === 'SCHEDULED' ? (input.fireAt ?? null) : null },
      voided: false,
      mods,
    };
    if (input.note !== undefined) item.note = input.note;
    return item;
  }

  function findItem(doc: SimOrder, uid: string | undefined): SimOrder['items'][number] {
    const item = uid ? doc.items.find((i) => i.uid === uid) : doc.items[0];
    if (!item) throw new SimError(404, 'line not found');
    return item;
  }

  async function act(merchantId: string, orderId: string, a: any): Promise<{ order: SimOrder; eventId: string; delivery: string }> {
    const m = await merchantById(merchantId);
    const doc = await loadOrder(merchantId, orderId);
    let summary: string;
    switch (a.action) {
      case 'fire': {
        const item = findItem(doc, a.uid);
        const add = a.qty !== undefined ? num(String(a.qty)) : num(item.qty) - num(item.fired_qty);
        if (!(add > 0)) throw new SimError(422, 'nothing to release');
        item.fired_qty = fmt(Math.min(num(item.qty), num(item.fired_qty) + add));
        if (num(item.fired_qty) >= num(item.qty)) item.hold = { type: 'NONE', fire_at: null };
        summary = `Released ${fmt(add)} × ${item.title}`;
        break;
      }
      case 'fire_all':
        for (const item of doc.items.filter((i) => !i.voided)) {
          item.fired_qty = item.qty;
          item.hold = { type: 'NONE', fire_at: null };
        }
        summary = 'Released the whole order';
        break;
      case 'set_qty': {
        const item = findItem(doc, a.uid);
        const next = String(a.qty);
        if (!QTY.test(next) || num(next) <= 0) throw new SimError(422, 'invalid quantity');
        const wasFullyFired = item.hold.type === 'NONE' && num(item.fired_qty) >= num(item.qty);
        summary = `${item.title} quantity ${item.qty} → ${next}`;
        item.qty = next;
        item.fired_qty = wasFullyFired ? next : fmt(Math.min(num(item.fired_qty), num(next)));
        break;
      }
      case 'set_mods': {
        const item = findItem(doc, a.uid);
        const rebuilt = await buildItem(merchantId, item.uid, { catalogId: item.catalog_id, variationId: item.variation_id, qty: item.qty, mods: a.mods ?? [] });
        item.mods = rebuilt.mods;
        summary = `${item.title} modifiers changed`;
        break;
      }
      case 'set_note': {
        const item = findItem(doc, a.uid);
        if (a.note === undefined) delete item.note;
        else item.note = a.note;
        summary = `${item.title} note ${a.note === null ? 'cleared' : 'changed'}`;
        break;
      }
      case 'void_item': {
        const item = findItem(doc, a.uid);
        item.voided = true;
        summary = `${item.title} voided`;
        break;
      }
      case 'add_item': {
        const uid = `li_${doc.items.length + 1}`;
        const item = await buildItem(merchantId, uid, a.item ?? {});
        doc.items.push(item);
        summary = `Added ${item.qty} × ${item.title}`;
        break;
      }
      case 'cancel':
        doc.status = 'CANCELLED';
        summary = 'Order cancelled';
        break;
      case 'pay':
        doc.payment = 'PAID';
        summary = 'Payment taken';
        break;
      case 'refund':
        doc.payment = a.partial ? 'PARTIAL_REFUND' : 'REFUNDED';
        summary = a.partial ? 'Partial refund' : 'Refund';
        break;
      case 'close':
        doc.status = 'CLOSED';
        summary = 'Order closed';
        break;
      case 'set_table':
        if (a.table === undefined) delete doc.table;
        else doc.table = a.table;
        summary = 'Table changed';
        break;
      default:
        throw new SimError(422, `unknown action "${a.action}"`);
    }
    return commit(m, doc, summary, false);
  }

  async function tick(): Promise<{ fired: number; delivered: number }> {
    let fired = 0;
    let delivered = 0;
    const due = await q(
      `SELECT merchant_id, id FROM simpos.orders o WHERE doc->>'status' = 'OPEN' AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(o.doc->'items') i WHERE i->'hold'->>'type' = 'SCHEDULED' AND (i->'hold'->>'fire_at')::timestamptz <= $1)`,
      [now().toISOString()],
    );
    for (const d of due) {
      const m = await merchantById(d.merchant_id);
      const doc = await loadOrder(d.merchant_id, d.id);
      for (const item of doc.items) {
        if (item.hold.type === 'SCHEDULED' && item.hold.fire_at && new Date(item.hold.fire_at) <= now() && !item.voided) {
          item.fired_qty = item.qty;
          item.hold = { type: 'NONE', fire_at: null };
          fired++;
        }
      }
      await commit(m, doc, 'Scheduled release', false);
    }
    const retry = await q(
      `SELECT e.merchant_id, e.id FROM simpos.events e JOIN simpos.merchants m ON m.id = e.merchant_id
       WHERE m.delivery_mode = 'auto' AND e.status IN ('failed', 'pending') AND e.attempts < 6 ORDER BY e.seq LIMIT 50`,
    );
    for (const r of retry) if (await deliver(r.merchant_id, r.id)) delivered++;
    return { fired, delivered };
  }

  const app = Fastify({ logger: false, bodyLimit: 262144 });
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof SimError ? err.status : (err.statusCode ?? 500);
    reply.status(status).send({ error: status >= 500 ? 'simulator error' : err.message });
  });

  const control = (req: FastifyRequest) => {
    const given = Buffer.from(String(req.headers['x-sim-control-token'] ?? ''));
    const want = Buffer.from(opts.controlToken);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw new SimError(401, 'control token required');
  };
  const provider = async (req: FastifyRequest) => {
    const key = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    const [m] = await q('SELECT * FROM simpos.merchants WHERE id = $1', [String(req.headers['x-sim-merchant'] ?? '')]);
    const a = Buffer.from(key);
    const b = Buffer.from(m?.api_key ?? '');
    if (!m || a.length !== b.length || !timingSafeEqual(a, b) || !m.credentials_valid) throw new SimError(401, 'invalid credentials');
    return m;
  };

  app.get('/health', async () => ({ status: 'ok', service: 'simulated-pos', synthetic: true }));

  // ---- Provider API (what RELAY's adapter calls) ----
  app.get('/provider/v1/locations', async (req) => {
    const m = await provider(req);
    return { locations: await q('SELECT id, name FROM simpos.locations WHERE merchant_id = $1 ORDER BY id', [m.id]) };
  });
  app.get('/provider/v1/catalog', async (req) => {
    const m = await provider(req);
    return {
      revision: m.catalog_revision,
      items: await q('SELECT id, variation_id, title, variation_title, sold_by, category FROM simpos.catalog_items WHERE merchant_id = $1 ORDER BY id, variation_id', [m.id]),
      modifiers: await q('SELECT id, title, grp AS "group" FROM simpos.catalog_modifiers WHERE merchant_id = $1 ORDER BY id', [m.id]),
    };
  });
  app.get('/provider/v1/orders/:orderId', async (req, reply) => {
    const m = await provider(req);
    const [o] = await q('SELECT doc FROM simpos.orders WHERE merchant_id = $1 AND id = $2', [m.id, (req.params as any).orderId]);
    if (!o) return reply.status(404).send({ error: 'order not found' });
    return o.doc;
  });
  app.get('/provider/v1/orders', async (req) => {
    const m = await provider(req);
    const { cursor = '0', limit = '50', location } = req.query as Record<string, string>;
    const lim = Math.min(100, Math.max(1, Number(limit) || 50));
    const rows = await q(
      'SELECT doc, change_seq FROM simpos.orders WHERE merchant_id = $1 AND change_seq > $2 AND ($4::text IS NULL OR location_id = $4) ORDER BY change_seq LIMIT $3',
      [m.id, Number(cursor) || 0, lim + 1, location ?? null],
    );
    const page = rows.slice(0, lim);
    return { orders: page.map((r) => r.doc), next_cursor: String(page.length ? page[page.length - 1].change_seq : cursor), has_more: rows.length > lim };
  });

  // ---- Control API (developer tooling only; guarded by a local control token) ----
  app.post('/control/merchants', async (req) => {
    control(req);
    const b = (req.body ?? {}) as any;
    const id = String(b.merchantId ?? `m_${randomBytes(5).toString('hex')}`);
    if (!/^[a-z0-9_]{3,40}$/.test(id)) throw new SimError(422, 'invalid merchant id');
    const [existing] = await q('SELECT 1 FROM simpos.merchants WHERE id = $1', [id]);
    if (existing) throw new SimError(409, 'merchant already exists');
    const apiKey = `simkey_${randomBytes(18).toString('base64url')}`;
    const signingSecret = `simsec_${randomBytes(24).toString('base64url')}`;
    await q('INSERT INTO simpos.merchants (id, name, api_key, signing_secret, webhook_url) VALUES ($1,$2,$3,$4,$5)', [
      id,
      String(b.name ?? 'Synthetic restaurant'),
      apiKey,
      signingSecret,
      b.webhookUrl ?? null,
    ]);
    await q('INSERT INTO simpos.locations (merchant_id, id, name) VALUES ($1,$2,$3), ($1,$4,$5)', [id, `${id}_main`, 'Main dining room', `${id}_patio`, 'Patio bar']);
    for (const i of DEFAULT_ITEMS) {
      await q('INSERT INTO simpos.catalog_items (merchant_id, id, title, sold_by, category) VALUES ($1,$2,$3,$4,$5)', [id, i.id, i.title, i.sold_by, i.category ?? null]);
    }
    for (const mod of DEFAULT_MODS) await q('INSERT INTO simpos.catalog_modifiers (merchant_id, id, title, grp) VALUES ($1,$2,$3,$4)', [id, mod.id, mod.title, mod.grp]);
    return { merchantId: id, apiKey, signingSecret };
  });
  app.post('/control/merchants/:merchantId/settings', async (req) => {
    control(req);
    const m = await merchantById((req.params as any).merchantId);
    const b = (req.body ?? {}) as any;
    if (b.deliveryMode !== undefined && !['auto', 'hold'].includes(b.deliveryMode)) throw new SimError(422, 'deliveryMode is auto or hold');
    await q(
      'UPDATE simpos.merchants SET webhook_url = coalesce($2, webhook_url), delivery_mode = coalesce($3, delivery_mode), credentials_valid = coalesce($4, credentials_valid) WHERE id = $1',
      [m.id, b.webhookUrl ?? null, b.deliveryMode ?? null, b.credentialsValid ?? null],
    );
    const [after] = await q('SELECT delivery_mode, credentials_valid, webhook_url IS NOT NULL AS has_webhook FROM simpos.merchants WHERE id = $1', [m.id]);
    return { deliveryMode: after.delivery_mode, credentialsValid: after.credentials_valid, webhookRegistered: after.has_webhook };
  });
  app.post('/control/merchants/:merchantId/catalog', async (req) => {
    control(req);
    const m = await merchantById((req.params as any).merchantId);
    const b = (req.body ?? {}) as any;
    for (const i of b.items ?? []) {
      await q(
        `INSERT INTO simpos.catalog_items (merchant_id, id, variation_id, title, variation_title, sold_by, category) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (merchant_id, id, variation_id) DO UPDATE SET title = EXCLUDED.title, variation_title = EXCLUDED.variation_title, sold_by = EXCLUDED.sold_by, category = EXCLUDED.category`,
        [m.id, i.id, i.variationId ?? '', i.title, i.variationTitle ?? null, i.soldBy ?? 'UNIT', i.category ?? null],
      );
    }
    for (const mod of b.modifiers ?? []) {
      await q(
        'INSERT INTO simpos.catalog_modifiers (merchant_id, id, title, grp) VALUES ($1,$2,$3,$4) ON CONFLICT (merchant_id, id) DO UPDATE SET title = EXCLUDED.title, grp = EXCLUDED.grp',
        [m.id, mod.id, mod.title, mod.group ?? null],
      );
    }
    await q('UPDATE simpos.merchants SET catalog_revision = catalog_revision + 1 WHERE id = $1', [m.id]);
    return { ok: true };
  });
  app.get('/control/merchants/:merchantId/state', async (req) => {
    control(req);
    const m = await merchantById((req.params as any).merchantId);
    const orders = await q(`SELECT doc FROM simpos.orders WHERE merchant_id = $1 ORDER BY change_seq DESC LIMIT 40`, [m.id]);
    const events = await q(
      `SELECT id, order_id AS "orderId", rev, summary, status, attempts, last_response AS "lastResponse" FROM simpos.events WHERE merchant_id = $1 ORDER BY seq DESC LIMIT 60`,
      [m.id],
    );
    return {
      merchantId: m.id,
      name: m.name,
      deliveryMode: m.delivery_mode,
      credentialsValid: m.credentials_valid,
      locations: await q('SELECT id, name FROM simpos.locations WHERE merchant_id = $1 ORDER BY id', [m.id]),
      catalog: {
        items: await q('SELECT id, variation_id AS "variationId", title, sold_by AS "soldBy" FROM simpos.catalog_items WHERE merchant_id = $1 ORDER BY id', [m.id]),
        modifiers: await q('SELECT id, title, grp AS "group" FROM simpos.catalog_modifiers WHERE merchant_id = $1 ORDER BY id', [m.id]),
      },
      orders: orders.map((o) => o.doc),
      events,
    };
  });
  app.post('/control/merchants/:merchantId/orders', async (req) => {
    control(req);
    const m = await merchantById((req.params as any).merchantId);
    const b = (req.body ?? {}) as any;
    const [loc] = await q('SELECT id FROM simpos.locations WHERE merchant_id = $1 AND id = $2', [m.id, b.locationId]);
    if (!loc) throw new SimError(422, 'unknown location');
    if (!Array.isArray(b.items) || b.items.length === 0) throw new SimError(422, 'an order needs at least one item');
    const [c] = await q<{ n: number }>('UPDATE simpos.merchants SET order_counter = order_counter + 1 WHERE id = $1 RETURNING order_counter AS n', [m.id]);
    const n = c!.n;
    const items: SimOrder['items'] = [];
    for (const [i, input] of (b.items as any[]).entries()) items.push(await buildItem(m.id, `li_${i + 1}`, input));
    const doc: SimOrder = {
      id: `ord_${String(n).padStart(6, '0')}`,
      merchant: m.id,
      location: loc.id,
      rev: 0,
      // Ticket references are text and keep their leading zeros.
      ticket: String(b.ticket ?? String(n).padStart(4, '0')),
      channel: b.channel ?? 'DINE_IN',
      status: 'OPEN',
      payment: 'UNPAID',
      opened_at: now().toISOString(),
      updated_at: now().toISOString(),
      items,
    };
    if (b.table !== undefined) doc.table = b.table;
    if (b.pickupName !== undefined) doc.pickup_name = b.pickupName;
    return commit(m, doc, `Ticket ${doc.ticket} created`, true);
  });
  app.post('/control/merchants/:merchantId/orders/:orderId/actions', async (req) => {
    control(req);
    const p = req.params as any;
    return act(p.merchantId, p.orderId, req.body ?? {});
  });
  app.post('/control/merchants/:merchantId/events/:eventId/:op', async (req) => {
    control(req);
    const p = req.params as any;
    const m = await merchantById(p.merchantId);
    if (p.op === 'deliver' || p.op === 'resend') {
      // Resend posts the identical event again with a fresh signature; RELAY must treat it as a duplicate.
      return { delivered: await deliver(m.id, p.eventId) };
    }
    if (p.op === 'skip') {
      const r = await q(`UPDATE simpos.events SET status = 'skipped' WHERE merchant_id = $1 AND id = $2 AND status IN ('held', 'pending', 'failed') RETURNING id`, [
        m.id,
        p.eventId,
      ]);
      if (r.length === 0) throw new SimError(409, 'event is not waiting for delivery');
      return { skipped: true };
    }
    throw new SimError(404, 'unknown operation');
  });
  app.post('/control/merchants/:merchantId/flush', async (req) => {
    control(req);
    const m = await merchantById((req.params as any).merchantId);
    const order = ((req.body ?? {}) as any).order === 'reverse' ? 'DESC' : 'ASC';
    const held = await q(`SELECT id FROM simpos.events WHERE merchant_id = $1 AND status IN ('held', 'failed', 'pending') ORDER BY seq ${order}`, [m.id]);
    let delivered = 0;
    for (const e of held) if (await deliver(m.id, e.id)) delivered++;
    return { attempted: held.length, delivered };
  });
  app.post('/control/tick', async (req) => {
    control(req);
    return tick();
  });

  let timer: NodeJS.Timeout | null = null;
  if (opts.background) {
    timer = setInterval(() => {
      tick().catch(() => {});
    }, 2000);
    timer.unref();
  }

  return {
    app,
    tick,
    async close() {
      if (timer) clearInterval(timer);
      await app.close();
      await pool.end();
    },
  };
}

export type { FastifyReply };

// Test world: an isolated relay_test_* database per test file, migrated from scratch, with
// fixture businesses created through the owner role and every action executed as the
// non-owner runtime role through the same command executor the API uses.
import { randomBytes, randomUUID } from 'node:crypto';
import { dropDatabase, ensureCluster, ensureDatabase } from '../../../scripts/lib/pg.mjs';
import { type AppDeps, type CommandReceipt, executeCommand } from '../../src/app/executor.ts';
import { registerAllHandlers } from '../../src/app/handlers/index.ts';
import { runLocationTx } from '../../src/app/location-tx.ts';
import { type ApplyResult, applyOrderRevision } from '../../src/app/order-apply.ts';
import { type Config, loadConfig } from '../../src/config.ts';
import type { CanonicalLine, CanonicalOrderSnapshot } from '../../src/contracts/provider.ts';
import { migrate, migrateControl } from '../../src/db/migrate.ts';
import { makePool, type Pool, withTx } from '../../src/db/pool.ts';
import { PERMISSIONS, type Permission, type Role, type Scope } from '../../src/domain/permissions.ts';
import { RelayError } from '../../src/errors.ts';

export interface World {
  config: Config;
  deps: AppDeps;
  app: Pool;
  owner: Pool;
  faults: { at: string | null };
  business(name?: string): Promise<Biz>;
  close(): Promise<void>;
}

export async function createWorld(): Promise<World> {
  ensureCluster();
  const name = `relay_test_${randomBytes(5).toString('hex')}`;
  ensureDatabase(name);
  ensureDatabase(`${name}_ctl`);
  const config = loadConfig({ RELAY_ENV: 'test', RELAY_DB_NAME: name });
  await migrate(config.database.owner);
  await migrateControl(config.database.control);
  registerAllHandlers();
  const app = makePool(config.database.app, 12);
  const owner = makePool(config.database.owner, 4);
  const faults: { at: string | null } = { at: null };
  const deps: AppDeps = {
    pool: app,
    config,
    services: { adapters: {} },
    faultHook: (point) => {
      if (faults.at === point) {
        faults.at = null;
        throw new Error(`injected fault at ${point}`);
      }
    },
  };
  return {
    config,
    deps,
    app,
    owner,
    faults,
    business: (label = 'Synthetic Bistro') => createBusiness({ deps, app, owner }, label),
    async close() {
      await app.end();
      await owner.end();
      dropDatabase(name);
      dropDatabase(`${name}_ctl`);
    },
  };
}

export interface OrderDraft {
  externalOrderId: string;
  revision: number;
  displayReference: string;
  serviceType: 'dine_in' | 'takeout' | 'delivery';
  tableRef?: string | null;
  pickupRef?: string | null;
  /** A fixed day in the past when left out. */
  placedAt?: string;
  commercialState: 'open' | 'completed' | 'canceled';
  paymentState: 'unpaid' | 'paid' | 'partially_refunded' | 'refunded';
  lines: CanonicalLine[];
}

export interface Biz {
  businessId: string;
  locationId: string;
  connectionId: string;
  ownerScope: Scope;
  /** Execute a command as the given scope (default: owner). Returns the receipt. */
  cmd(type: string, payload: Record<string, unknown>, opts?: { as?: Scope; commandId?: string }): Promise<CommandReceipt>;
  /** Execute and return the RelayError instead of throwing. */
  fail(type: string, payload: Record<string, unknown>, opts?: { as?: Scope; commandId?: string }): Promise<RelayError>;
  staff(name: string, role: Role, permissions: Permission[], stationIds?: string[] | null): Promise<Scope>;
  menuItem(externalItemId: string, name: string, opts?: { quantityKind?: 'count' | 'weighed' }): Promise<string>;
  /** A new order draft; mutate it and call deliver() to apply the next revision through intake. */
  order(ref: string, lines: Array<Partial<CanonicalLine> & { externalItemId: string; quantity: string }>): OrderDraft;
  line(externalLineId: string, externalItemId: string, quantity: string, released: string, extra?: Partial<CanonicalLine>): CanonicalLine;
  deliver(draft: OrderDraft, opts?: { bump?: boolean; source?: 'webhook' | 'reconciliation' }): Promise<ApplyResult>;
  snapshot(draft: OrderDraft): CanonicalOrderSnapshot;
  /** Stock for one ingredient as [onHand, reserved, available] with 3 decimals. */
  stock(ingredientId: string): Promise<[string, string, string]>;
  sql<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  /** Board tasks for an order: one row per current station task. */
  tasks(orderId: string): Promise<
    Array<{
      taskId: string;
      attemptId: string;
      station: string;
      stationId: string;
      taskState: string;
      attemptState: string;
      portionNo: number;
      item: string;
      orderVersion: number;
      runId: string;
      runVersion: number;
      attemptVersion: number;
      generation: number;
    }>
  >;
  /** Start / ready a task with the current versions. */
  act(
    type: 'kitchen.startTask' | 'kitchen.undoStart' | 'kitchen.readyTask' | 'kitchen.recallTask',
    taskId: string,
    opts?: { as?: Scope; commandId?: string },
  ): Promise<CommandReceipt>;
  run(orderId: string): Promise<{ runId: string; runVersion: number; orderVersion: number; state: string; generation: number }>;
}

async function createBusiness(w: { deps: AppDeps; app: Pool; owner: Pool }, label: string): Promise<Biz> {
  const businessId = randomUUID();
  const q = async <T = any>(text: string, params?: unknown[]): Promise<T[]> => (await w.owner.query(text, params as any[])).rows as T[];
  await q('INSERT INTO businesses (id, display_name) VALUES ($1, $2)', [businessId, label]);
  const [loc] = await q<{ id: string }>(`INSERT INTO locations (business_id, name, timezone) VALUES ($1, $2, 'America/New_York') RETURNING id`, [businessId, `${label} · Main`]);
  const locationId = loc!.id;
  await q(`INSERT INTO location_runtime (business_id, location_id, writer_id) VALUES ($1, $2, 'test-writer')`, [businessId, locationId]);
  const merchant = `m_${randomBytes(4).toString('hex')}`;
  const [conn] = await q<{ id: string }>(
    `INSERT INTO pos_connections (business_id, location_id, provider, display_name, endpoint_id, external_merchant_id, external_location_id, external_location_name, status, secret_ref)
     VALUES ($1, $2, 'simulated', 'Simulated POS', $3, $4, 'loc_1', 'Main', 'mapped', $5) RETURNING id`,
    [businessId, locationId, `ep_${randomBytes(6).toString('hex')}`, merchant, `sec_${randomBytes(4).toString('hex')}`],
  );
  const connectionId = conn!.id;

  const staff = async (name: string, role: Role, permissions: Permission[], stationIds: string[] | null = null): Promise<Scope> => {
    const email = `${name.toLowerCase().replace(/[^a-z0-9]/g, '.')}.${randomBytes(3).toString('hex')}@example.test`;
    const [u] = await q<{ id: string }>(`INSERT INTO users (identity_subject, email, display_name) VALUES ($1, $1, $2) RETURNING id`, [email, name]);
    const [m] = await q<{ id: string }>('INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3) RETURNING id', [businessId, u!.id, role]);
    await q('INSERT INTO location_grants (business_id, membership_id, location_id, permissions, station_ids) VALUES ($1, $2, $3, $4, $5)', [
      businessId,
      m!.id,
      locationId,
      permissions,
      stationIds,
    ]);
    const [s] = await q<{ id: string }>(`INSERT INTO sessions (token_hash, user_id, kind, expires_at) VALUES ($1, $2, 'password', now() + interval '1 hour') RETURNING id`, [
      randomBytes(16).toString('hex'),
      u!.id,
    ]);
    return {
      requestId: `req_${randomBytes(4).toString('hex')}`,
      sessionId: s!.id,
      userId: u!.id,
      userName: name,
      businessId,
      locationId,
      membershipId: m!.id,
      role,
      deviceId: null,
      permissions: new Set(permissions),
      stationIds,
    };
  };
  const ownerScope = await staff('Olivia Owner', 'owner', [...PERMISSIONS]);

  let seq = 0;
  const snapshot = (d: OrderDraft): CanonicalOrderSnapshot => ({
    schemaVersion: 1,
    externalMerchantId: merchant,
    externalLocationId: 'loc_1',
    externalOrderId: d.externalOrderId,
    revision: d.revision,
    displayReference: d.displayReference,
    serviceType: d.serviceType,
    ...(d.tableRef !== undefined ? { tableRef: d.tableRef } : {}),
    ...(d.pickupRef !== undefined ? { pickupRef: d.pickupRef } : {}),
    commercialState: d.commercialState,
    paymentState: d.paymentState,
    placedAt: d.placedAt ?? '2026-12-24T17:00:00.000Z',
    updatedAt: new Date().toISOString(),
    lines: structuredClone(d.lines),
    warnings: [],
  });

  const biz: Biz = {
    businessId,
    locationId,
    connectionId,
    ownerScope,
    staff,
    sql: q,
    snapshot,
    async cmd(type, payload, opts = {}) {
      return executeCommand(w.deps, opts.as ?? ownerScope, { commandId: opts.commandId ?? `cmd_${randomUUID()}`, type, payload });
    },
    async fail(type, payload, opts = {}) {
      try {
        await biz.cmd(type, payload, opts);
      } catch (e) {
        if (e instanceof RelayError) return e;
        throw e;
      }
      throw new Error(`${type} was expected to be rejected but was applied`);
    },
    async menuItem(externalItemId, name, opts = {}) {
      const [r] = await q<{ id: string }>(
        `INSERT INTO menu_items (business_id, location_id, connection_id, external_item_id, name, quantity_kind) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [businessId, locationId, connectionId, externalItemId, name, opts.quantityKind ?? 'count'],
      );
      return r!.id;
    },
    line(externalLineId, externalItemId, quantity, released, extra = {}) {
      return {
        externalLineId,
        externalItemId,
        name: extra.name ?? externalItemId,
        quantity,
        releasedQuantity: released,
        hold: released === '0' ? 'held' : 'none',
        canceled: false,
        modifiers: [],
        ...extra,
      };
    },
    order(ref, lines) {
      seq++;
      return {
        externalOrderId: `ord_${seq}_${randomBytes(3).toString('hex')}`,
        revision: 0,
        displayReference: ref,
        serviceType: 'dine_in',
        tableRef: '12',
        commercialState: 'open',
        paymentState: 'unpaid',
        lines: lines.map((l, i) => biz.line(l.externalLineId ?? `ln_${i + 1}`, l.externalItemId, l.quantity, l.releasedQuantity ?? l.quantity, l)),
      };
    },
    async deliver(draft, opts = {}) {
      if (opts.bump !== false) draft.revision++;
      const snap = snapshot(draft);
      const out = await runLocationTx(w.deps, { businessId, locationId, actor: { userId: null, deviceId: null, label: 'POS intake', requestId: null } }, (ctx) =>
        applyOrderRevision(ctx, connectionId, snap, opts.source ?? 'webhook'),
      );
      return out.value;
    },
    async stock(ingredientId) {
      const [b] = await q<{ on_hand: string; reserved: string }>('SELECT on_hand, reserved FROM stock_balances WHERE ingredient_id = $1', [ingredientId]);
      const f = (v: number) => v.toFixed(3);
      return [f(Number(b!.on_hand)), f(Number(b!.reserved)), f(Number(b!.on_hand) - Number(b!.reserved))];
    },
    async tasks(orderId) {
      return q(
        `SELECT t.id AS "taskId", a.id AS "attemptId", s.label AS station, s.id AS "stationId", t.state AS "taskState", a.state AS "attemptState", w.portion_no AS "portionNo",
                a.snapshot->>'itemName' AS item, o.version AS "orderVersion", r.id AS "runId", r.version AS "runVersion", a.version AS "attemptVersion", r.generation
         FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id JOIN station_tasks t ON t.attempt_id = a.id AND t.state <> 'canceled'
         JOIN stations s ON s.id = t.station_id JOIN work_units w ON w.id = a.work_unit_id JOIN fulfillment_runs r ON r.id = a.run_id JOIN commercial_orders o ON o.id = a.order_id
         WHERE a.order_id = $1 AND q.status = 'required' ORDER BY r.generation, w.order_line_id, w.portion_no, s.sort_order`,
        [orderId],
      );
    },
    async act(type, taskId, opts = {}) {
      const [t] = await q(
        `SELECT o.version AS ov, r.version AS rv, a.version AS av FROM station_tasks t JOIN preparation_attempts a ON a.id = t.attempt_id
         JOIN fulfillment_runs r ON r.id = a.run_id JOIN commercial_orders o ON o.id = a.order_id WHERE t.id = $1`,
        [taskId],
      );
      return biz.cmd(type, { taskId, expectedOrderVersion: t.ov, expectedRunVersion: t.rv, expectedAttemptVersion: t.av }, opts);
    },
    async run(orderId) {
      const [r] = await q(
        `SELECT r.id AS "runId", r.version AS "runVersion", o.version AS "orderVersion", r.state, r.generation FROM fulfillment_runs r JOIN commercial_orders o ON o.id = r.order_id
         WHERE r.order_id = $1 ORDER BY r.generation DESC LIMIT 1`,
        [orderId],
      );
      return r;
    },
  };
  return biz;
}

/** Standard burger kitchen used by the acceptance scenarios: 5.000 kg beef, 10 buns, Grill + Assembly. */
export async function burgerKitchen(biz: Biz): Promise<{ grill: string; assembly: string; beef: string; buns: string; recipeId: string; burgerItem: string }> {
  const grill = (await biz.cmd('config.createStation', { label: 'Grill' })).result.stationId as string;
  const assembly = (await biz.cmd('config.createStation', { label: 'Assembly' })).result.stationId as string;
  const beef = (await biz.cmd('inventory.createIngredient', { name: 'Ground beef', baseUnit: 'kg', openingQuantity: '5.000' })).result.ingredientId as string;
  const buns = (await biz.cmd('inventory.createIngredient', { name: 'Burger buns', baseUnit: 'each', openingQuantity: '10' })).result.ingredientId as string;
  const recipeId = (
    await biz.cmd('config.publishRecipe', {
      name: 'Classic burger',
      components: [
        { ingredientId: beef, quantity: '0.150', unit: 'kg' },
        { ingredientId: buns, quantity: '1', unit: 'each' },
      ],
    })
  ).result.recipeId as string;
  const burgerItem = await biz.menuItem('item_burger', 'Burger');
  await biz.cmd('config.mapMenuItem', { menuItemId: burgerItem, recipeId, stationIds: [grill, assembly] });
  return { grill, assembly, beef, buns, recipeId, burgerItem };
}

export { withTx };

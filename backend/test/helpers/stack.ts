// Full local stack for HTTP-level tests: a fresh relay_test_* database, the real API, the real
// Simulated POS service and the real worker functions, all talking over HTTP on loopback ports.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { dropDatabase, ensureCluster, ensureDatabase } from '../../../scripts/lib/pg.mjs';
import { type Api, buildApi } from '../../src/api/server.ts';
import { drainJobs } from '../../src/app/integration.ts';
import { buildRuntime, type Runtime } from '../../src/compose.ts';
import { type Config, loadConfig } from '../../src/config.ts';
import { migrate, migrateControl } from '../../src/db/migrate.ts';
import { makePool, type Pool } from '../../src/db/pool.ts';
import { buildSimulator, type Simulator } from '../../src/simulator/app.ts';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export interface HttpResult<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export interface Auth {
  token?: string | null;
  device?: string | null;
}

export interface SseEvent {
  event: string;
  id: string | null;
  data: any;
}

export interface SseClient {
  events: SseEvent[];
  /** Resolve with the first event (already received or future) matching the predicate. */
  waitFor(pred: (e: SseEvent) => boolean, timeoutMs?: number): Promise<SseEvent>;
  close(): void;
  closed: Promise<void>;
  status: number;
}

export interface Stack {
  config: Config;
  base: string;
  owner: Pool;
  faults: { at: string | null };
  runtime: Runtime;
  http<T = any>(method: string, path: string, opts?: Auth & { body?: unknown; raw?: string; headers?: Record<string, string> }): Promise<HttpResult<T>>;
  /** Execute a command; throws with the error body when not 200. */
  cmd(auth: Auth, locationId: string, type: string, payload: Record<string, unknown>, opts?: { commandId?: string; authorityEpoch?: number }): Promise<any>;
  /** Execute a command and return the raw HTTP result. */
  tryCmd(auth: Auth, locationId: string, type: string, payload: Record<string, unknown>, opts?: { commandId?: string; authorityEpoch?: number }): Promise<HttpResult>;
  get<T = any>(auth: Auth, path: string): Promise<T>;
  /** Simulated POS control API, called directly. */
  sim<T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>;
  /** Run the worker until no job is due. */
  drain(): Promise<number>;
  sse(auth: Auth, locationId: string, cursor?: string | null): Promise<SseClient>;
  sql<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  /** Stop and start the API process components on the same database (service restart). */
  restartApi(): Promise<void>;
  database: string;
  controlDatabase: string;
  /** Stop every process of this stack and keep its databases (a stopped, fenced writer). */
  stop(): Promise<void>;
  close(): Promise<void>;
}

export interface StackOptions {
  /** Run on an existing database (for example one restored from a backup) instead of a new one. */
  database?: string;
  /** The recovery registry database. It lives outside the operational backup and restore scope. */
  controlDatabase?: string;
  env?: Record<string, string>;
}

export async function createStack(opts: StackOptions = {}): Promise<Stack> {
  ensureCluster();
  const name = opts.database ?? `relay_test_${randomBytes(5).toString('hex')}`;
  const controlName = opts.controlDatabase ?? `${name}_ctl`;
  if (!opts.database) ensureDatabase(name);
  if (!opts.controlDatabase) ensureDatabase(controlName);
  const apiPort = await freePort();
  const simPort = await freePort();
  const config = loadConfig({
    RELAY_ENV: 'test',
    RELAY_DB_NAME: name,
    RELAY_CONTROL_DB_NAME: controlName,
    RELAY_API_PORT: String(apiPort),
    RELAY_SIM_PORT: String(simPort),
    RELAY_HEARTBEAT_MS: '400',
    ...(opts.env ?? {}),
  });
  await migrate(config.database.owner);
  await migrateControl(config.database.control);
  const owner = makePool(config.database.owner, 3);
  const faults: { at: string | null } = { at: null };
  const faultHook = (point: string) => {
    if (faults.at === point) {
      faults.at = null;
      throw new Error(`injected fault at ${point}`);
    }
  };

  const simulator: Simulator = await buildSimulator({ databaseUrl: config.database.sim, controlToken: config.simControlToken, background: false });
  await simulator.app.listen({ port: simPort, host: '127.0.0.1' });

  let runtime: Runtime;
  let api: Api;
  const startApi = async () => {
    runtime = buildRuntime(config, { faultHook });
    api = await buildApi({
      ...runtime.deps,
      simulatorClient: runtime.simulatorClient,
      logger: false,
      mail: runtime.mailbox,
      onInternalError: (err) => console.error('API 500:', err),
    });
    await api.hub.start();
    await api.app.listen({ port: apiPort, host: '127.0.0.1' });
  };
  await startApi();
  const base = `http://127.0.0.1:${apiPort}`;
  const openStreams = new Set<SseClient>();

  const http: Stack['http'] = async (method, path, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.device) headers['x-relay-device'] = opts.device;
    let body: string | undefined;
    if (opts.raw !== undefined) body = opts.raw;
    else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${base}${path}`, { method, headers, body });
    const text = await res.text();
    let parsed: any = text;
    if ((res.headers.get('content-type') ?? '').includes('json')) parsed = text ? JSON.parse(text) : null;
    return { status: res.status, body: parsed, headers: res.headers };
  };

  const tryCmd: Stack['tryCmd'] = (auth, locationId, type, payload, opts = {}) =>
    http('POST', `/api/v1/locations/${locationId}/commands`, {
      ...auth,
      body: { commandId: opts.commandId ?? randomUUID(), type, payload, ...(opts.authorityEpoch ? { authorityEpoch: opts.authorityEpoch } : {}) },
    });

  const stack: Stack = {
    config,
    base,
    owner,
    faults,
    get runtime() {
      return runtime;
    },
    http,
    tryCmd,
    async cmd(auth, locationId, type, payload, opts) {
      const r = await tryCmd(auth, locationId, type, payload, opts);
      if (r.status !== 200) throw new Error(`${type} failed with ${r.status}: ${JSON.stringify(r.body)}`);
      return r.body;
    },
    async get(auth, path) {
      const r = await http('GET', path, auth);
      if (r.status !== 200) throw new Error(`GET ${path} failed with ${r.status}: ${JSON.stringify(r.body)}`);
      return r.body;
    },
    async sim(method, path, body) {
      const res = await fetch(`http://127.0.0.1:${simPort}${path}`, {
        method,
        headers: { 'x-sim-control-token': config.simControlToken, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      });
      const parsed = await res.json();
      if (res.status !== 200) throw new Error(`simulator ${path} failed with ${res.status}: ${JSON.stringify(parsed)}`);
      return parsed as any;
    },
    drain: () => drainJobs(runtime.integration, { backoffSeconds: 0 }),
    async sse(auth, locationId, cursor) {
      const headers: Record<string, string> = { accept: 'text/event-stream' };
      if (auth.token) headers.authorization = `Bearer ${auth.token}`;
      const ac = new AbortController();
      const res = await fetch(`${base}/api/v1/locations/${locationId}/events${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { headers, signal: ac.signal });
      const events: SseEvent[] = [];
      const waiters: Array<{ pred: (e: SseEvent) => boolean; resolve: (e: SseEvent) => void }> = [];
      let done!: () => void;
      const closed = new Promise<void>((r) => {
        done = r;
      });
      const client: SseClient = {
        events,
        status: res.status,
        closed,
        waitFor(pred, timeoutMs = 4000) {
          const hit = events.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((resolve, reject) => {
            const w = {
              pred,
              resolve: (e: SseEvent) => {
                clearTimeout(t);
                resolve(e);
              },
            };
            const t = setTimeout(() => {
              waiters.splice(waiters.indexOf(w), 1);
              reject(new Error(`no matching stream event within ${timeoutMs} ms; saw: ${events.map((e) => e.event).join(', ')}`));
            }, timeoutMs);
            waiters.push(w);
          });
        },
        close() {
          ac.abort();
        },
      };
      if (res.status !== 200 || !res.body) {
        done();
        return client;
      }
      openStreams.add(client);
      void (async () => {
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        try {
          for (;;) {
            const { value, done: end } = await reader.read();
            if (end) break;
            buf += decoder.decode(value, { stream: true });
            let i = buf.indexOf('\n\n');
            while (i >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              i = buf.indexOf('\n\n');
              let event = 'message';
              let id: string | null = null;
              let data = '';
              for (const line of block.split('\n')) {
                if (line.startsWith('event: ')) event = line.slice(7);
                else if (line.startsWith('id: ')) id = line.slice(4);
                else if (line.startsWith('data: ')) data += line.slice(6);
              }
              if (!data) continue;
              const e: SseEvent = { event, id, data: JSON.parse(data) };
              events.push(e);
              for (const w of [...waiters]) {
                if (w.pred(e)) {
                  waiters.splice(waiters.indexOf(w), 1);
                  w.resolve(e);
                }
              }
            }
          }
        } catch {
          /* aborted or server closed */
        } finally {
          openStreams.delete(client);
          done();
        }
      })();
      return client;
    },
    async sql(text, params) {
      return (await owner.query(text, params as any[])).rows;
    },
    async restartApi() {
      for (const s of [...openStreams]) s.close();
      await api.close();
      await runtime.close();
      await startApi();
    },
    database: name,
    controlDatabase: controlName,
    async stop() {
      for (const s of [...openStreams]) s.close();
      await api.close();
      await runtime.close();
      await simulator.close();
      await owner.end();
    },
    async close() {
      await stack.stop();
      dropDatabase(name);
      if (!opts.controlDatabase) dropDatabase(controlName);
    },
  };
  return stack;
}

export interface Restaurant {
  owner: { token: string };
  email: string;
  password: string;
  businessId: string;
  locationId: string;
  connectionId: string;
  merchantId: string;
  simLocationId: string;
  stations: Record<string, string>;
  ingredients: Record<string, string>;
  recipeId: string;
  menu: Record<string, string>;
}

let counter = 0;

/**
 * A ready restaurant built entirely through the public API, the same way the app's setup does it:
 * sign up, create the business, connect and map the Simulated POS, import the menu, create
 * stations, ingredients with opening counts, publish the burger recipe and route it.
 */
export async function burgerRestaurant(s: Stack, label = 'Synthetic Bistro'): Promise<Restaurant> {
  const email = `owner${++counter}.${randomBytes(3).toString('hex')}@example.test`;
  const password = 'correct-horse-battery';
  const signup = await s.http('POST', '/api/v1/auth/signup', { body: { email, password, displayName: 'Olivia Owner' } });
  if (signup.status !== 200) throw new Error(`signup failed: ${JSON.stringify(signup.body)}`);
  const owner = { token: signup.body.token as string };
  const created = await s.http('POST', '/api/v1/businesses', {
    ...owner,
    body: { businessName: label, locationName: 'Main', timezone: 'America/New_York', serviceDayCutoff: '04:00' },
  });
  if (created.status !== 200) throw new Error(`create business failed: ${JSON.stringify(created.body)}`);
  const { businessId, locationId } = created.body;
  const connect = await s.cmd(owner, locationId, 'pos.connect', { provider: 'simulated' });
  const connectionId = connect.result.connectionId as string;
  const simLocationId = connect.result.locations[0].externalLocationId as string;
  const merchantId = (await s.get(owner, `/api/v1/locations/${locationId}/integration`)).connection.externalMerchantId as string;
  await s.cmd(owner, locationId, 'pos.mapLocation', { connectionId, externalLocationId: simLocationId });
  await s.cmd(owner, locationId, 'pos.importMenu', { connectionId });
  const grill = (await s.cmd(owner, locationId, 'config.createStation', { label: 'Grill' })).result.stationId as string;
  const assembly = (await s.cmd(owner, locationId, 'config.createStation', { label: 'Assembly' })).result.stationId as string;
  const beef = (
    await s.cmd(owner, locationId, 'inventory.createIngredient', { name: 'Ground beef', baseUnit: 'kg', lowStockThreshold: '1', openingQuantity: '5.000', openingUnit: 'kg' })
  ).result.ingredientId as string;
  const buns = (
    await s.cmd(owner, locationId, 'inventory.createIngredient', { name: 'Burger buns', baseUnit: 'each', lowStockThreshold: '4', openingQuantity: '10', openingUnit: 'each' })
  ).result.ingredientId as string;
  const recipe = await s.cmd(owner, locationId, 'config.publishRecipe', {
    name: 'Burger',
    components: [
      { ingredientId: beef, quantity: '0.150', unit: 'kg' },
      { ingredientId: buns, quantity: '1', unit: 'each' },
    ],
  });
  const recipeId = recipe.result.recipeId as string;
  const menu = await s.get(owner, `/api/v1/locations/${locationId}/menu`);
  const byExternal: Record<string, string> = {};
  for (const m of menu.items) byExternal[m.externalItemId] = m.id;
  await s.cmd(owner, locationId, 'config.mapMenuItem', { menuItemId: byExternal.itm_burger, recipeId, stationIds: [grill, assembly] });
  return {
    owner,
    email,
    password,
    businessId,
    locationId,
    connectionId,
    merchantId,
    simLocationId,
    stations: { grill, assembly },
    ingredients: { beef, buns },
    recipeId,
    menu: byExternal,
  };
}

/** Stock for one ingredient as [onHand, reserved, available], read through the API. */
export async function stockOf(s: Stack, auth: Auth, locationId: string, ingredientId: string): Promise<[string, string, string]> {
  const inv = await s.get(auth, `/api/v1/locations/${locationId}/inventory`);
  const i = inv.ingredients.find((x: any) => x.id === ingredientId);
  const f = (v: string) => Number(v).toFixed(3);
  return [f(i.onHand), f(i.reserved), f(i.available)];
}

export interface StaffOnDevice {
  token: string;
  deviceToken: string;
  deviceId: string;
  membershipId: string;
  pin: string;
}

/**
 * A random four-digit PIN the server accepts. The server refuses one repeated digit (7777) and
 * runs up or down (4567, 8765); a random draw lands on one of those about once in 500 times,
 * so those draws are thrown away here instead of failing a test that is about something else.
 */
export function randomStaffPin(): string {
  for (;;) {
    const pin = String(2580 + Math.floor(Math.random() * 7000));
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) continue;
    return pin;
  }
}

/**
 * Invite a staff member, redeem the invitation, pair a device with an enrollment code and unlock it
 * with the person's PIN — the complete access path a kitchen tablet goes through.
 */
export async function staffOnDevice(
  s: Stack,
  r: Restaurant,
  who: { name: string; role: 'kitchen' | 'expediter' | 'manager'; stationIds?: string[] | null; permissions?: string[]; pin?: string },
  device: { label: string; mode: 'station' | 'expediter' | 'manager'; stationIds?: string[] },
): Promise<StaffOnDevice> {
  const pin = who.pin ?? randomStaffPin();
  const email = `${who.name.toLowerCase().replace(/[^a-z0-9]/g, '.')}.${randomBytes(3).toString('hex')}@example.test`;
  const inv = await s.cmd(r.owner, r.locationId, 'access.invite', {
    displayName: who.name,
    email,
    role: who.role,
    ...(who.permissions ? { permissions: who.permissions } : {}),
    ...(who.stationIds !== undefined ? { stationIds: who.stationIds } : {}),
  });
  const redeemed = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: 'kitchen-staff-password', pin } });
  if (redeemed.status !== 200) throw new Error(`redeem failed: ${JSON.stringify(redeemed.body)}`);
  const enr = await s.cmd(r.owner, r.locationId, 'access.createEnrollment', {
    label: device.label,
    mode: device.mode,
    ...(device.stationIds ? { stationIds: device.stationIds } : {}),
  });
  const paired = await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: enr.result.shownOnce.code } });
  if (paired.status !== 200) throw new Error(`enroll failed: ${JSON.stringify(paired.body)}`);
  const deviceToken = paired.body.deviceToken as string;
  const ctx = await s.http('GET', '/api/v1/auth/device', { device: deviceToken });
  const me = ctx.body.staff.find((x: any) => x.displayName === who.name);
  if (!me) throw new Error(`${who.name} is not offered on device ${device.label}: ${JSON.stringify(ctx.body)}`);
  const unlocked = await s.http('POST', '/api/v1/auth/device/unlock', { device: deviceToken, body: { membershipId: me.membershipId, pin } });
  if (unlocked.status !== 200) throw new Error(`unlock failed: ${JSON.stringify(unlocked.body)}`);
  return { token: unlocked.body.token, deviceToken, deviceId: paired.body.device.id, membershipId: me.membershipId, pin };
}

/** Send a ticket from the Simulated POS through the app's development control route. */
export async function sendTicket(s: Stack, r: Restaurant, body: Record<string, unknown>): Promise<{ order: any; eventId: string; delivery: string }> {
  const res = await s.http('POST', `/api/v1/locations/${r.locationId}/dev/simpos/orders`, { ...r.owner, body });
  if (res.status !== 200) throw new Error(`simulated ticket failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function posAction(s: Stack, r: Restaurant, simOrderId: string, action: Record<string, unknown>): Promise<{ order: any; eventId: string; delivery: string }> {
  const res = await s.http('POST', `/api/v1/locations/${r.locationId}/dev/simpos/orders/${simOrderId}/actions`, { ...r.owner, body: action });
  if (res.status !== 200) throw new Error(`simulated action failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

/** The board order for a POS ticket reference, as a given session sees it. */
export async function boardOrder(s: Stack, auth: Auth, locationId: string, displayReference: string): Promise<any | null> {
  const b = await s.get(auth, `/api/v1/locations/${locationId}/board`);
  return b.orders.find((o: any) => o.displayReference === displayReference) ?? null;
}

/** Start or mark ready the given station's task on a portion, using the versions the board shows. */
export async function taskCommand(
  s: Stack,
  auth: Auth,
  locationId: string,
  type: 'kitchen.startTask' | 'kitchen.readyTask' | 'kitchen.recallTask',
  order: any,
  portion: any,
  stationId: string,
  opts: { commandId?: string } = {},
): Promise<HttpResult> {
  const task = portion.tasks.find((t: any) => t.stationId === stationId);
  if (!task) throw new Error('no task for that station on this portion');
  return s.tryCmd(
    auth,
    locationId,
    type,
    { taskId: task.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: portion.version },
    opts,
  );
}

// Seeds the local development stack with synthetic fixtures, entirely through the public API:
// a ready restaurant ("Harbor Street Grill"), and a second unrelated business ("Cedar Table Café")
// used to prove tenant isolation. Development only; every name, account and number is synthetic.
//
// The fixture sign-ins below exist only in a disposable local database. They are not credentials
// for anything real, and the iOS app contains none of them.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, REPO_ROOT } from '../src/config.ts';

const config = loadConfig();
if (config.env !== 'development') throw new Error('Seeding synthetic fixtures is only available in the development environment.');
const base = config.apiBaseUrl;

export const FIXTURE_PASSWORD = 'relay-demo-2026';
export const FIXTURES = {
  harbor: {
    business: 'Harbor Street Grill',
    location: 'Main kitchen',
    owner: { name: 'Olivia Owner', email: 'owner@harbor.example.test', pin: '9051' },
    staff: [
      { name: 'Marco Manager', email: 'manager@harbor.example.test', role: 'manager', pin: '6142', stations: null as string[] | null },
      { name: 'Gary Grill', email: 'grill@harbor.example.test', role: 'kitchen', pin: '4827', stations: ['Grill'] },
      { name: 'Ana Assembly', email: 'assembly@harbor.example.test', role: 'kitchen', pin: '5913', stations: ['Assembly'] },
      { name: 'Fay Fryer', email: 'fry@harbor.example.test', role: 'kitchen', pin: '3608', stations: ['Fry'] },
      { name: 'Eli Expediter', email: 'expo@harbor.example.test', role: 'expediter', pin: '7306', stations: null },
    ],
  },
  cedar: { business: 'Cedar Table Café', location: 'Counter', owner: { name: 'Carla Cedar', email: 'owner@cedar.example.test' } },
} as const;

interface Res {
  status: number;
  body: any;
}

async function call(method: string, path: string, token: string | null, body?: unknown): Promise<Res> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text && (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text };
}

async function ok(method: string, path: string, token: string | null, body?: unknown): Promise<any> {
  const r = await call(method, path, token, body);
  if (r.status !== 200) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const cmd = async (token: string, locationId: string, type: string, payload: Record<string, unknown>) =>
  (await ok('POST', `/api/v1/locations/${locationId}/commands`, token, { commandId: randomUUID(), type, payload })).result;

async function ownerSession(email: string, name: string): Promise<{ token: string; existing: boolean }> {
  const signin = await call('POST', '/api/v1/auth/signin', null, { email, password: FIXTURE_PASSWORD });
  if (signin.status === 200) return { token: signin.body.token, existing: true };
  const signup = await ok('POST', '/api/v1/auth/signup', null, { email, password: FIXTURE_PASSWORD, displayName: name });
  return { token: signup.token, existing: false };
}

async function waitFor<T>(what: string, fn: () => Promise<T | null>, seconds = 20): Promise<T> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}. Is the worker running? (./scripts/dev-up)`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function seedHarbor(): Promise<Record<string, unknown>> {
  const f = FIXTURES.harbor;
  const owner = await ownerSession(f.owner.email, f.owner.name);
  const session = await ok('GET', '/api/v1/session', owner.token);
  if (session.businesses.length > 0) {
    const b = session.businesses[0];
    return { businessId: b.id, locationId: b.locations[0].id, alreadySeeded: true };
  }
  const { businessId, locationId } = await ok('POST', '/api/v1/businesses', owner.token, {
    businessName: f.business,
    locationName: f.location,
    timezone: 'America/New_York',
    // Test runs move this away from the present, so the restaurant's day cannot end halfway through one.
    serviceDayCutoff: process.env.RELAY_SEED_DAY_CUTOFF ?? '04:00',
  });
  const c = (type: string, payload: Record<string, unknown>) => cmd(owner.token, locationId, type, payload);

  const connect = await c('pos.connect', { provider: 'simulated' });
  await c('pos.mapLocation', { connectionId: connect.connectionId, externalLocationId: connect.locations[0].externalLocationId });
  await c('pos.importMenu', { connectionId: connect.connectionId });

  const station: Record<string, string> = {};
  for (const label of ['Grill', 'Assembly', 'Fry']) station[label] = (await c('config.createStation', { label })).stationId;

  const ing: Record<string, string> = {};
  const ingredient = async (key: string, name: string, baseUnit: string, opening: string, low: string) => {
    ing[key] = (await c('inventory.createIngredient', { name, baseUnit, lowStockThreshold: low, openingQuantity: opening, openingUnit: baseUnit })).ingredientId;
  };
  // Acceptance A starts from exactly 5.000 kg of beef and 10 buns.
  await ingredient('beef', 'Ground beef', 'kg', '5.000', '1');
  await ingredient('buns', 'Burger buns', 'each', '10', '4');
  await ingredient('cheddar', 'Cheddar slices', 'each', '40', '10');
  await ingredient('potatoes', 'Potatoes', 'kg', '12.000', '3');
  await ingredient('salad', 'Salad mix', 'kg', '3.000', '0.5');
  await ingredient('brisket', 'Smoked brisket', 'kg', '6.000', '1');
  await ingredient('soda', 'Soda cans', 'each', '48', '12');
  await c('inventory.setConversion', { ingredientId: ing.soda, fromUnit: 'case', basePerUnit: '24' });
  await c('inventory.setConversion', { ingredientId: ing.buns, fromUnit: 'bag', basePerUnit: '8' });

  const recipe: Record<string, string> = {};
  recipe.burger = (
    await c('config.publishRecipe', {
      name: 'Burger',
      components: [
        { ingredientId: ing.beef, quantity: '0.150', unit: 'kg' },
        { ingredientId: ing.buns, quantity: '1', unit: 'each' },
      ],
      modifierRules: [
        { externalModifierId: 'mod_cheese', effect: 'adjust', ingredientId: ing.cheddar, quantity: '1', unit: 'each', direction: 'add' },
        { externalModifierId: 'mod_extra_patty', effect: 'adjust', ingredientId: ing.beef, quantity: '0.150', unit: 'kg', direction: 'add' },
        { externalModifierId: 'mod_no_bun', effect: 'adjust', ingredientId: ing.buns, quantity: '1', unit: 'each', direction: 'remove' },
        { externalModifierId: 'mod_well_done', effect: 'none' },
        // mod_gluten_free is deliberately left unmapped: ordering it shows the "unmapped modifier" exception.
      ],
    })
  ).recipeId;
  recipe.fries = (await c('config.publishRecipe', { name: 'Fries', components: [{ ingredientId: ing.potatoes, quantity: '0.200', unit: 'kg' }] })).recipeId;
  recipe.salad = (await c('config.publishRecipe', { name: 'House salad', components: [{ ingredientId: ing.salad, quantity: '0.120', unit: 'kg' }] })).recipeId;
  recipe.brisket = (await c('config.publishRecipe', { name: 'Brisket by weight', components: [{ ingredientId: ing.brisket, quantity: '1', unit: 'kg' }] })).recipeId;
  recipe.soda = (await c('config.publishRecipe', { name: 'Soda', components: [{ ingredientId: ing.soda, quantity: '1', unit: 'each' }] })).recipeId;

  const menu = await ok('GET', `/api/v1/locations/${locationId}/menu`, owner.token);
  const item = (ext: string) => menu.items.find((m: any) => m.externalItemId === ext).id as string;
  await c('config.mapMenuItem', { menuItemId: item('itm_burger'), recipeId: recipe.burger, stationIds: [station.Grill, station.Assembly] });
  await c('config.mapMenuItem', { menuItemId: item('itm_fries'), recipeId: recipe.fries, stationIds: [station.Fry] });
  await c('config.mapMenuItem', { menuItemId: item('itm_salad'), recipeId: recipe.salad, stationIds: [station.Assembly] });
  await c('config.mapMenuItem', { menuItemId: item('itm_brisket'), recipeId: recipe.brisket, stationIds: [station.Grill], quantityKind: 'weighed' });
  await c('config.mapMenuItem', { menuItemId: item('itm_soda'), recipeId: recipe.soda, stationIds: [station.Assembly] });
  // itm_special is deliberately left without a recipe or station: it shows up under missing coverage.

  await c('access.setPin', { pin: f.owner.pin });
  for (const p of f.staff) {
    const inv = await c('access.invite', { displayName: p.name, email: p.email, role: p.role, ...(p.stations ? { stationIds: p.stations.map((s) => station[s]) } : {}) });
    await ok('POST', '/api/v1/auth/invitations/redeem', null, { code: inv.shownOnce.code, password: FIXTURE_PASSWORD, pin: p.pin });
  }

  // A little history that leaves burger stock untouched: one finished order of fries and a salad.
  const sent = await ok('POST', `/api/v1/locations/${locationId}/dev/simpos/orders`, owner.token, {
    ticket: '0007',
    table: '4',
    items: [
      { catalogId: 'itm_fries', qty: '2' },
      { catalogId: 'itm_salad', qty: '1' },
    ],
  });
  const board = () => ok('GET', `/api/v1/locations/${locationId}/board`, owner.token);
  const find = async () => (await board()).orders.find((o: any) => o.displayReference === sent.order.ticket && o.portions.length === 3) ?? null;
  await waitFor('the seeded ticket to reach the kitchen', find);
  for (const type of ['kitchen.startTask', 'kitchen.readyTask']) {
    for (let i = 0; i < 3; i++) {
      const o = await find();
      const p = o.portions[i];
      const t = p.tasks[0];
      await c(type, { taskId: t.id, expectedOrderVersion: o.version, expectedRunVersion: o.run.version, expectedAttemptVersion: p.version });
    }
  }
  const ready = await find();
  await c('kitchen.handoff', { runId: ready.run.id, expectedOrderVersion: ready.version, expectedRunVersion: ready.run.version });
  await c('inventory.receive', { ingredientId: ing.soda, quantity: '1', unit: 'case', note: 'Weekly delivery' });
  await c('inventory.recordSpoilage', { ingredientId: ing.salad, quantity: '0.200', unit: 'kg', reason: 'Wilted at open' });

  return { businessId, locationId, connectionId: connect.connectionId, stations: station, ingredients: ing };
}

async function seedCedar(): Promise<Record<string, unknown>> {
  const f = FIXTURES.cedar;
  const owner = await ownerSession(f.owner.email, f.owner.name);
  const session = await ok('GET', '/api/v1/session', owner.token);
  if (session.businesses.length > 0) return { businessId: session.businesses[0].id, locationId: session.businesses[0].locations[0].id, alreadySeeded: true };
  const { businessId, locationId } = await ok('POST', '/api/v1/businesses', owner.token, {
    businessName: f.business,
    locationName: f.location,
    timezone: 'America/Chicago',
    serviceDayCutoff: '03:00',
  });
  await cmd(owner.token, locationId, 'config.createStation', { label: 'Counter' });
  await cmd(owner.token, locationId, 'inventory.createIngredient', { name: 'Espresso beans', baseUnit: 'kg', openingQuantity: '2.000', openingUnit: 'kg' });
  return { businessId, locationId };
}

const harbor = await seedHarbor();
const cedar = await seedCedar();
const merchant = (await ok('GET', `/api/v1/locations/${harbor.locationId}/integration`, (await ownerSession(FIXTURES.harbor.owner.email, FIXTURES.harbor.owner.name)).token))
  .connection;
mkdirSync(join(REPO_ROOT, '.local'), { recursive: true });
// Identifiers only (no secrets): used by the simulator CLI and the demo scripts.
writeFileSync(
  join(REPO_ROOT, '.local', 'demo.json'),
  `${JSON.stringify({ harbor: { ...harbor, merchantId: merchant.externalMerchantId, simLocationId: merchant.externalLocationId }, cedar }, null, 2)}\n`,
);
console.log(
  harbor.alreadySeeded ? 'Synthetic fixtures were already present.' : 'Seeded synthetic fixtures: Harbor Street Grill (ready restaurant) and Cedar Table Café (second business).',
);

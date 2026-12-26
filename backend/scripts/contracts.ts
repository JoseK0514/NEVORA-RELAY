// Generates the contract shared with the iOS app: the OpenAPI document, the command catalog and
// real API responses recorded from a scripted scenario on a throwaway database. The iOS unit tests
// decode every recorded response with the app's models, so a server change that the app cannot
// read fails the build instead of failing in a kitchen.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../src/config.ts';
import { boardOrder, burgerRestaurant, createStack, posAction, sendTicket, staffOnDevice, taskCommand } from '../test/helpers/stack.ts';

const out = join(REPO_ROOT, 'contracts');
const fixtures = join(out, 'fixtures');
rmSync(fixtures, { recursive: true, force: true });
mkdirSync(fixtures, { recursive: true });

// Identifiers and timestamps differ on every run; replace them with stable values so the
// committed files only change when the contract does.
const ids = new Map<string, string>();
const stable = (text: string): string =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => {
      if (!ids.has(m)) ids.set(m, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`);
      return ids.get(m) as string;
    })
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(\d{3})?Z/g, '2026-01-15T17:30:00.000Z')
    .replace(/"(serviceDay|service_day)":(\s*)"\d{4}-\d{2}-\d{2}"/g, '"$1":$2"2026-01-15"')
    .replace(/\b(rl[pds]_)[A-Za-z0-9_-]{20,}/g, '$1EXAMPLE')
    .replace(/\bm_[0-9a-f]{10}\b/g, 'm_example')
    .replace(/req_00000000-[0-9a-f-]+/g, 'req_example')
    .replace(/[a-z.]+\.[0-9a-f]{6}@example\.test/g, (m) => m.replace(/\.[0-9a-f]{6}@/, '@'))
    .replace(/"recoveryCode":(\s*)"[A-Z0-9-]{19}"/g, '"recoveryCode":$1"ABCD-EFGH-JKLM-NPQR"')
    .replace(/"code":(\s*)"[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}"/g, '"code":$1"ABCD-EFGH-JKLM"');
const save = (name: string, body: unknown) => writeFileSync(join(fixtures, `${name}.json`), `${stable(JSON.stringify(body, null, 2))}\n`);

const s = await createStack();
try {
  const r = await burgerRestaurant(s, 'Contract Kitchen');
  const L = `/api/v1/locations/${r.locationId}`;
  const get = (path: string, auth: { token?: string; device?: string } = r.owner) => s.get(auth, path);

  save('meta', await get('/api/v1/meta', {}));
  save('signin', (await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: r.password } })).body);
  save('recovery-code', (await s.http('POST', '/api/v1/auth/recovery-code', { ...r.owner, body: { password: r.password } })).body);
  save('error-invalid-credentials', (await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: 'wrong-password-1' } })).body);
  save('setup-in-progress', await get(`${L}/setup`));

  // Cheese is mapped; gluten-free is not, which raises an exception.
  await s.cmd(r.owner, r.locationId, 'config.publishRecipe', {
    recipeId: r.recipeId,
    name: 'Burger',
    components: [
      { ingredientId: r.ingredients.beef, quantity: '0.150', unit: 'kg' },
      { ingredientId: r.ingredients.buns, quantity: '1', unit: 'each' },
    ],
    modifierRules: [{ externalModifierId: 'mod_well_done', effect: 'none' }],
  });
  await s.cmd(r.owner, r.locationId, 'inventory.setConversion', { ingredientId: r.ingredients.buns, fromUnit: 'bag', basePerUnit: '8' });

  const inviteReceipt = await s.cmd(r.owner, r.locationId, 'access.invite', { displayName: 'Pat Pending', email: 'pat.pending@example.test', role: 'manager' });
  save('command-invite', inviteReceipt);
  const grill = await staffOnDevice(
    s,
    r,
    { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!], pin: '4827' },
    { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
  );
  const expo = await staffOnDevice(s, r, { name: 'Eli Expediter', role: 'expediter', pin: '7306' }, { label: 'Pass tablet', mode: 'expediter' });
  save('command-enrollment', await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'Spare tablet', mode: 'station', stationIds: [r.stations.assembly] }));
  save('device-context', await get('/api/v1/auth/device', { device: grill.deviceToken }));
  save('session-owner', await get('/api/v1/session'));
  save('session-station', await get('/api/v1/session', grill));
  save('session-expediter', await get('/api/v1/session', expo));

  // Order A: two burgers, one held; a note and a mapped modifier.
  const a = await sendTicket(s, r, {
    ticket: '0042',
    table: '12',
    items: [{ catalogId: 'itm_burger', qty: '2', hold: 'HOLD', mods: [{ id: 'mod_well_done' }], note: 'No onions' }],
  });
  await s.drain();
  save('board-held', await get(`${L}/board`, expo));
  await posAction(s, r, a.order.id, { action: 'fire_all' });
  await s.drain();
  let o = await boardOrder(s, grill, r.locationId, '0042');
  save('command-start', (await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.grill!)).body);
  // The same portion again with the version this device last saw: a conflict that names the current state.
  save('error-version-conflict', (await taskCommand(s, grill, r.locationId, 'kitchen.readyTask', o, o.portions[0], r.stations.grill!)).body);
  // A modifier change after preparation began needs a decision.
  await posAction(s, r, a.order.id, { action: 'set_mods', uid: 'li_1', mods: [{ id: 'mod_gluten_free' }] });
  // Order B: takeout with an unrouted item and a pickup name.
  await sendTicket(s, r, {
    ticket: '0043',
    channel: 'TAKEOUT',
    pickupName: 'Sam',
    items: [
      { catalogId: 'itm_special', qty: '1' },
      { catalogId: 'itm_burger', qty: '1' },
    ],
  });
  // Order C: finished and handed off.
  await sendTicket(s, r, { ticket: '0044', table: '3', items: [{ catalogId: 'itm_burger', qty: '1' }] });
  await s.drain();
  for (const type of ['kitchen.startTask', 'kitchen.readyTask'] as const) {
    for (const station of [r.stations.grill!, r.stations.assembly!]) {
      const c = await boardOrder(s, r.owner, r.locationId, '0044');
      await taskCommand(s, r.owner, r.locationId, type, c, c.portions[0], station);
    }
  }
  const c = await boardOrder(s, r.owner, r.locationId, '0044');
  save('command-handoff', await s.cmd(expo, r.locationId, 'kitchen.handoff', { runId: c.run.id, expectedOrderVersion: c.version, expectedRunVersion: c.run.version }));
  o = await boardOrder(s, expo, r.locationId, '0042');
  save(
    'error-handoff-blocked',
    (await s.tryCmd(expo, r.locationId, 'kitchen.handoff', { runId: o.run.id, expectedOrderVersion: o.version, expectedRunVersion: o.run.version })).body,
  );

  await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '1', unit: 'bag', note: 'Morning delivery' });
  const spoil = await s.cmd(r.owner, r.locationId, 'inventory.recordSpoilage', { ingredientId: r.ingredients.beef, quantity: '0.250', unit: 'kg', reason: 'Left out overnight' });
  save('command-spoilage', spoil);
  await s.cmd(r.owner, r.locationId, 'inventory.correctMovement', { movementId: spoil.result.movementId, reason: 'Entered against the wrong ingredient' });
  const count = await s.cmd(r.owner, r.locationId, 'inventory.openCount', { ingredientId: r.ingredients.buns });
  await s.cmd(r.owner, r.locationId, 'inventory.recordCount', { countId: count.result.countId, observedQuantity: '15', unit: 'each', timing: 'confirmed' });
  save('command-count-finalize', await s.cmd(r.owner, r.locationId, 'inventory.finalizeCount', { countId: count.result.countId }));
  await s.cmd(r.owner, r.locationId, 'inventory.openCount', { ingredientId: r.ingredients.beef });

  save('board-expediter', await get(`${L}/board`, expo));
  save('board-station', await get(`${L}/board`, grill));
  save('board-owner', await get(`${L}/board`));
  save('overview', await get(`${L}/overview`));
  // The checklist is complete only when every menu item has a station, so the rest are routed
  // here, after the boards above were recorded with the menu as the kitchen had it.
  const unrouted = (await get(`${L}/menu`)).items.filter((i: any) => i.stationIds.length === 0);
  for (const i of unrouted) await s.cmd(r.owner, r.locationId, 'config.mapMenuItem', { menuItemId: i.id, stationIds: [r.stations.grill!] });
  save('setup-complete', await get(`${L}/setup`));
  const orders = await get(`${L}/orders`);
  save('orders', orders);
  for (const row of orders.orders) save(`order-${row.displayReference}`, await get(`${L}/orders/${row.id}`));
  save('inventory', await get(`${L}/inventory`));
  save('ingredient-beef', await get(`${L}/inventory/${r.ingredients.beef}`));
  save('ingredient-buns', await get(`${L}/inventory/${r.ingredients.buns}`));
  save('recipes', await get(`${L}/recipes`));
  save('recipe-versions', await get(`${L}/recipes/${r.recipeId}/versions`));
  save('menu', await get(`${L}/menu`));
  save('team', await get(`${L}/team`));
  save('devices', await get(`${L}/devices`));
  save('integration', await get(`${L}/integration`));
  save('provider-locations', await get(`${L}/integration/provider-locations`));
  const ex = await get(`${L}/exceptions`);
  save('exceptions-open', ex);
  if (ex.exceptions[0])
    await s.cmd(r.owner, r.locationId, 'exceptions.resolve', { exceptionId: ex.exceptions[0].id, resolution: 'accepted', note: 'Seen and handled at the pass' });
  save('exceptions-resolved', await get(`${L}/exceptions?status=resolved`));
  save('audit', await get(`${L}/audit?limit=25`));
  save('daily-review', await get(`${L}/daily-review`));
  save('today', await get(`${L}/today`));
  save('recovery-none', await get(`${L}/recovery`));
  save('simpos-state', await get(`${L}/dev/simpos/state`));
  save('error-permission-denied', (await s.http('GET', `${L}/team`, expo)).body);
  save('error-not-found', (await s.http('GET', `${L}/orders/00000000-0000-4000-8000-00000000dead`, r.owner)).body);

  // Stream events as a client receives them.
  const b = await get(`${L}/board`, expo);
  const stream = await s.sse(expo, r.locationId, b.cursor);
  await stream.waitFor((e) => e.event === 'stream.open');
  await sendTicket(s, r, { ticket: '0045', table: '9', items: [{ catalogId: 'itm_burger', qty: '1' }] });
  await s.drain();
  await stream.waitFor((e) => e.event === 'kitchen.order.changed');
  await stream.waitFor((e) => e.event === 'heartbeat');
  stream.close();
  const seen = new Set<string>();
  save(
    'stream-events',
    stream.events.filter((e) => (seen.has(e.event) ? false : seen.add(e.event))).map((e) => ({ event: e.event, data: e.data })),
  );

  const openapi = (await s.http('GET', '/api/v1/openapi.json')).body;
  openapi.servers = [{ url: 'http://127.0.0.1:4310' }];
  writeFileSync(join(out, 'openapi.json'), `${JSON.stringify(openapi, null, 2)}\n`);
  writeFileSync(join(out, 'commands.json'), `${JSON.stringify((await s.http('GET', '/api/v1/commands/catalog')).body, null, 2)}\n`);
  console.log(`Wrote contracts/openapi.json, contracts/commands.json and ${ids.size > 0 ? 'recorded' : 'no'} fixtures to contracts/fixtures.`);

  // The person's own account. Last, so that adding to it renames nothing above.
  save('challenge', (await s.http('POST', '/api/v1/auth/email/confirm', { ...r.owner, body: {} })).body);
  await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: r.password, remember: true, deviceLabel: 'iPhone' } });
  save('sessions', await get('/api/v1/auth/sessions'));
  save('account-deletion', await get('/api/v1/auth/account/deletion'));
} finally {
  await s.close();
}

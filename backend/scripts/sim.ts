// Deterministic command-line control of the Simulated POS (development only).
// Talks to the simulator's control API on loopback; RELAY learns about every change only through
// the simulator's signed webhooks or reconciliation, exactly like a real provider.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, REPO_ROOT } from '../src/config.ts';

const config = loadConfig();
const demoFile = join(REPO_ROOT, '.local', 'demo.json');

function usage(): never {
  console.log(`Simulated POS control (synthetic data only)

  sim ticket <item:qty[:mod+mod]>... [--hold] [--schedule <seconds>] [--table <t>] [--pickup <name>] [--ticket <ref>] [--channel DINE_IN|TAKEOUT|DELIVERY]
  sim fire <order> [line] [qty]       release part of a held line (default: the rest of the first line)
  sim fire-all <order>                release everything
  sim qty <order> <line> <qty>        change a quantity
  sim mods <order> <line> [mod...]    replace a line's modifiers
  sim note <order> <line> [text]      set a note; no text clears it
  sim add <order> <item:qty>          add a line
  sim void <order> <line>             remove a line
  sim cancel|pay|refund|close <order> [--partial]
  sim mode <auto|hold>                hold = keep webhooks back until you deliver them
  sim events                          list recent deliveries
  sim deliver|resend|skip <event>     deliver a held event, send one again, or drop one
  sim flush [--reverse]               deliver everything held (optionally newest first)
  sim credentials <valid|invalid>     make the provider accept or reject RELAY's API key
  sim tick                            release due scheduled items and retry failed deliveries
  sim state                           show orders and deliveries

Items: burger fries salad brisket soda special     Modifiers: cheese extra_patty no_bun well_done gluten_free
Use --merchant <id> to target a merchant other than the seeded restaurant.`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const flag = (name: string): string | true | undefined => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const next = argv[i + 1];
  const takesValue = ['merchant', 'schedule', 'table', 'pickup', 'ticket', 'channel'].includes(name);
  argv.splice(i, takesValue ? 2 : 1);
  return takesValue ? (next ?? usage()) : true;
};
const merchantFlag = flag('merchant');
const hold = flag('hold');
const schedule = flag('schedule');
const table = flag('table');
const pickup = flag('pickup');
const ticket = flag('ticket');
const channel = flag('channel');
const reverse = flag('reverse');
const partial = flag('partial');
const [command, ...rest] = argv;
if (!command || command === 'help') usage();

const demo = existsSync(demoFile) ? JSON.parse(readFileSync(demoFile, 'utf8')) : null;
const merchant = typeof merchantFlag === 'string' ? merchantFlag : demo?.harbor?.merchantId;
if (!merchant) {
  console.error('No seeded restaurant found. Run ./scripts/dev-up first, or pass --merchant <id>.');
  process.exit(1);
}

async function control(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${config.simBaseUrl}${path}`, {
      method,
      headers: { 'x-sim-control-token': config.simControlToken, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    console.error('The Simulated POS service is not running. Start it with ./scripts/dev-up.');
    process.exit(1);
  }
  const out = (await res.json()) as any;
  if (res.status !== 200) {
    console.error(`Simulated POS refused: ${out.error ?? res.status}`);
    process.exit(1);
  }
  return out;
}

const parseItem = (spec: string) => {
  const [name, qty = '1', mods = ''] = spec.split(':');
  return { catalogId: `itm_${name}`, qty, mods: mods ? mods.split('+').map((m) => ({ id: `mod_${m}` })) : [] };
};
const orderId = (v: string | undefined): string => {
  if (!v) usage();
  return /^\d+$/.test(v) ? `ord_${v.padStart(6, '0')}` : v;
};
const lineId = (v: string | undefined): string | undefined => (v === undefined ? undefined : /^\d+$/.test(v) ? `li_${v}` : v);
const m = `/control/merchants/${merchant}`;
const act = (order: string | undefined, action: Record<string, unknown>) => control('POST', `${m}/orders/${orderId(order)}/actions`, action);
const show = (r: any) => {
  const o = r.order;
  const lines = o.items.map(
    (i: any) =>
      `    ${i.uid}  ${i.qty} × ${i.title}${i.mods.length ? ` [${i.mods.map((x: any) => x.title).join(', ')}]` : ''}  released ${i.fired_qty}${i.hold.type !== 'NONE' ? ` (${i.hold.type}${i.hold.fire_at ? ` until ${i.hold.fire_at}` : ''})` : ''}${i.voided ? '  VOIDED' : ''}`,
  );
  console.log(`${o.id}  ticket ${o.ticket}  rev ${o.rev}  ${o.status}/${o.payment}\n${lines.join('\n')}\n  delivery ${r.eventId}: ${r.delivery}`);
};

switch (command) {
  case 'ticket': {
    if (rest.length === 0) usage();
    const fireAt = typeof schedule === 'string' ? new Date(Date.now() + Number(schedule) * 1000).toISOString() : null;
    const items = rest.map((s) => ({ ...parseItem(s), ...(fireAt ? { hold: 'SCHEDULED', fireAt } : hold ? { hold: 'HOLD' } : {}) }));
    const location = demo?.harbor?.simLocationId ?? `${merchant}_main`;
    show(
      await control('POST', `${m}/orders`, {
        locationId: location,
        items,
        ...(typeof table === 'string' ? { table } : {}),
        ...(typeof pickup === 'string' ? { pickupName: pickup } : {}),
        ...(typeof ticket === 'string' ? { ticket } : {}),
        ...(typeof channel === 'string' ? { channel } : {}),
      }),
    );
    break;
  }
  case 'fire':
    show(await act(rest[0], { action: 'fire', uid: lineId(rest[1]), ...(rest[2] ? { qty: rest[2] } : {}) }));
    break;
  case 'fire-all':
    show(await act(rest[0], { action: 'fire_all' }));
    break;
  case 'qty':
    show(await act(rest[0], { action: 'set_qty', uid: lineId(rest[1]), qty: rest[2] ?? usage() }));
    break;
  case 'mods':
    show(await act(rest[0], { action: 'set_mods', uid: lineId(rest[1]), mods: rest.slice(2).map((x) => ({ id: `mod_${x}` })) }));
    break;
  case 'note':
    show(await act(rest[0], { action: 'set_note', uid: lineId(rest[1]), note: rest.length > 2 ? rest.slice(2).join(' ') : null }));
    break;
  case 'add':
    show(await act(rest[0], { action: 'add_item', item: parseItem(rest[1] ?? usage()) }));
    break;
  case 'void':
    show(await act(rest[0], { action: 'void_item', uid: lineId(rest[1]) }));
    break;
  case 'cancel':
  case 'pay':
  case 'close':
    show(await act(rest[0], { action: command }));
    break;
  case 'refund':
    show(await act(rest[0], { action: 'refund', partial: partial === true }));
    break;
  case 'mode':
    console.log(await control('POST', `${m}/settings`, { deliveryMode: rest[0] ?? usage() }));
    break;
  case 'credentials':
    console.log(await control('POST', `${m}/settings`, { credentialsValid: rest[0] === 'valid' }));
    break;
  case 'deliver':
  case 'resend':
  case 'skip':
    console.log(await control('POST', `${m}/events/${rest[0] ?? usage()}/${command}`, {}));
    break;
  case 'flush':
    console.log(await control('POST', `${m}/flush`, { order: reverse ? 'reverse' : 'fifo' }));
    break;
  case 'tick':
    console.log(await control('POST', '/control/tick', {}));
    break;
  case 'events': {
    const s = await control('GET', `${m}/state`);
    for (const e of s.events.slice(0, 25).reverse()) console.log(`${e.id}  ${e.orderId} rev ${e.rev}  ${String(e.status).padEnd(9)} tries ${e.attempts}  ${e.summary}`);
    break;
  }
  case 'state': {
    const s = await control('GET', `${m}/state`);
    console.log(`${s.name} (${s.merchantId})  delivery: ${s.deliveryMode}  credentials: ${s.credentialsValid ? 'valid' : 'invalid'}`);
    for (const o of s.orders.slice(0, 15))
      console.log(`  ${o.id}  ticket ${o.ticket}  rev ${o.rev}  ${o.status}/${o.payment}  ${o.items.map((i: any) => `${i.qty}×${i.title}(${i.fired_qty} released)`).join(', ')}`);
    break;
  }
  default:
    usage();
}

// What a browser run cannot do from a screen in a few minutes: make a ticket hours old, or put a new
// dish on the Simulated POS's menu. Only ever the run's own disposable database.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loadSecrets, PG_PORT, ROOT } from '../../scripts/lib/pg.mjs';

export function inDatabase(name) {
  if (!/^relay_test_/.test(name)) throw new Error(`Not a test database: ${name}`);
  const database = process.env.RELAY_WEB_BUILD === 'release' ? `${name}_release` : name;
  const say = (sql) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, 'scripts', 'lib', 'pg-admin.mjs'), database, sql], {
      env: { ...process.env, RELAY_PG_PORT: String(PG_PORT), PGPASSWORD: loadSecrets().RELAY_PG_ADMIN_PASSWORD },
      encoding: 'utf8',
    });
    if (status !== 0) throw new Error(`The test database refused: ${stderr.trim()}`);
    return stdout.trim();
  };
  return {
    /** The ticket has been in the kitchen for this long. */
    openedAgo(orderId, minutes) {
      if (!/^[0-9a-f-]{36}$/.test(orderId)) throw new Error(`Not an order: ${orderId}`);
      say(`UPDATE fulfillment_runs SET opened_at = now() - make_interval(secs => ${Number(minutes) * 60}) WHERE order_id = '${orderId}'`);
    },
    /** A dish added in the POS, which RELAY has not read yet. */
    newInPos(id, title) {
      if (![id, title].every((t) => /^[\w ]+$/.test(t))) throw new Error('Plain words only');
      say(`INSERT INTO simpos.catalog_items (merchant_id, id, variation_id, title, sold_by) SELECT id, '${id}', '', '${title}', 'UNIT' FROM simpos.merchants`);
    },
    /** A dish taken off the POS's menu. RELAY hears of it when it reads the menu again. */
    goneFromPos(id) {
      if (!/^\w+$/.test(id)) throw new Error('Plain words only');
      say(`DELETE FROM simpos.catalog_items WHERE id = '${id}'`);
      say('UPDATE simpos.merchants SET catalog_revision = catalog_revision + 1');
    },
    /** From now on the worker cannot take in a new order, and says so at once. A retry waits a few seconds in the queue, so its state can be read. */
    refuseNewOrders() {
      say(`CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'The order came without its items.'; END $$`);
      say('CREATE TRIGGER test_refuse BEFORE INSERT ON commercial_orders FOR EACH ROW EXECUTE FUNCTION test_refuse()');
      say('CREATE FUNCTION test_one_try() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.max_attempts := 1; RETURN NEW; END $$');
      say('CREATE TRIGGER test_one_try BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION test_one_try()');
      say(`CREATE FUNCTION test_queue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.next_run_at := now() + interval '5 seconds'; RETURN NEW; END $$`);
      say(`CREATE TRIGGER test_queue BEFORE UPDATE ON jobs FOR EACH ROW WHEN (OLD.state = 'needs_review' AND NEW.state = 'pending') EXECUTE FUNCTION test_queue()`);
    },
    /** What made it fail is put right. */
    takeNewOrders() {
      say('DROP TRIGGER test_refuse ON commercial_orders');
    },
    asBefore() {
      say('DROP FUNCTION test_refuse, test_one_try, test_queue CASCADE');
    },
  };
}

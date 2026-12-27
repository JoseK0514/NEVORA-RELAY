// Expire only the two connections this test opens on a disposable, loopback-only stack.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openRegistry } from '../../src/app/recovery.ts';
import { buildSimulator } from '../../src/simulator/app.ts';
import { createStack } from '../helpers/stack.ts';

test('the registry and simulator recover after PostgreSQL closes their idle connections', async () => {
  const s = await createStack();
  try {
    const label = `relay-test-${randomUUID()}`;
    const withIdleLimit = (source: string) => {
      const url = new URL(source);
      url.searchParams.set('options', '-c idle_session_timeout=1000');
      url.searchParams.set('application_name', label);
      return url.toString();
    };
    const connections = async () => (await s.sql('SELECT pid FROM pg_stat_activity WHERE application_name=$1', [label])).map((row) => row.pid);
    const sim = await buildSimulator({ databaseUrl: withIdleLimit(s.config.database.sim), controlToken: randomUUID(), background: false });
    const registry = openRegistry(withIdleLimit(s.config.database.control));
    try {
      const check = async () => {
        assert.equal(await registry.read('00000000-0000-0000-0000-000000000000'), null);
        assert.deepEqual(await sim.tick(), { fired: 0, delivered: 0 });
      };
      await check();
      assert.equal((await connections()).length, 2);
      for (let i = 0; i < 100 && (await connections()).length; ++i) await delay(50);
      assert.deepEqual(await connections(), []);
      await check();
      assert.equal((await connections()).length, 2);
    } finally {
      await Promise.all([sim.close(), registry.close()]);
    }
  } finally {
    await s.close();
  }
});

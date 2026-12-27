// Hosting guardrails run against disposable, local databases only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { acceptanceConfig, database } from '../../src/acceptance/config.ts';
import { acceptanceProbe } from '../../src/acceptance/readiness.ts';
import { prepareReviewer } from '../../src/acceptance/reviewer.ts';
import { buildApi } from '../../src/api/server.ts';
import { loadConfig } from '../../src/config.ts';
import { makePool } from '../../src/db/pool.ts';
import { burgerRestaurant, createStack } from '../helpers/stack.ts';

test('the acceptance API refuses public registration and exposes neither test controls nor email', async () => {
  const s = await createStack();
  try {
    const r = await burgerRestaurant(s, 'Trial restaurant');
    const api = await buildApi({
      ...s.runtime.deps,
      config: { ...s.config, env: 'acceptance', environmentLabel: 'Acceptance · synthetic data' },
      simulatorClient: s.runtime.simulatorClient,
      mail: null,
    });
    try {
      assert.equal((await api.app.inject({ method: 'GET', url: '/api/v1/health/ready' })).statusCode, 503, 'missing trial probe');
      const meta = (await api.app.inject({ method: 'GET', url: '/api/v1/meta' })).json();
      assert.equal(meta.environment.synthetic, true);
      assert.equal(meta.developmentControls, false);
      assert.equal(meta.email.available, false);
      assert.equal(meta.provider.real, false);
      const refused = await api.app.inject({
        method: 'POST',
        url: '/api/v1/auth/signup',
        payload: { email: 'new@example.test', displayName: 'New', password: randomBytes(18).toString('hex') },
      });
      assert.equal(refused.statusCode, 403);
      assert.equal((await api.app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).statusCode, 404);
      for (const [path, payload] of [
        ['signup/code', { email: 'new@example.test', displayName: 'New' }],
        ['signup/code/use', { challengeId: '7ae9c550-d146-4831-8dfb-5980175e3709', code: '123456' }],
      ] as const) {
        const attempt = await api.app.inject({ method: 'POST', url: `/api/v1/auth/${path}`, payload });
        assert.equal(attempt.statusCode, 403);
        assert.equal(attempt.json().error.code, 'TRIAL_INVITATION_REQUIRED');
      }
      const headers = { authorization: `Bearer ${r.owner.token}` };
      const dev = await api.app.inject({ method: 'GET', url: `/api/v1/locations/${r.locationId}/dev/simpos/state`, headers });
      assert.equal(dev.statusCode, 404);
      const board = await api.app.inject({ method: 'GET', url: `/api/v1/locations/${r.locationId}/board`, headers });
      assert.equal(board.statusCode, 200);
      const demo = await api.app.inject({ method: 'POST', url: '/api/v1/demo-restaurant', headers, payload: { timezone: 'America/Puerto_Rico' } });
      assert.equal(demo.statusCode, 200);
      await s.drain();
      const kitchen = await api.app.inject({ method: 'GET', url: `/api/v1/locations/${demo.json().locationId}/board`, headers });
      assert.equal(kitchen.json().orders.length, 2);
    } finally {
      await api.close();
    }
  } finally {
    await s.close();
  }
});

test('development and production cannot start the hosted trial by accident', () => {
  assert.throws(() => loadConfig({ RELAY_ENV: 'operating' }), /not available/);
  assert.throws(() => loadConfig({ RELAY_ENV: 'development', RELAY_PG_HOST: 'nonlocal.invalid' }), /non-local/);
  assert.throws(() => loadConfig({ RELAY_ENV: 'acceptance' }));
});

test('trial configuration requires separate roles, registry, TLS, known proxies and synthetic mode', () => {
  const trial = {
    RELAY_ENV: 'acceptance',
    RELAY_DATA_MODE: 'synthetic',
    PORT: '10000',
    RELAY_ACCEPTANCE_APP_URL: 'postgres://relay_app:fiction@trial.example.test/relay_test_acceptance?sslmode=verify-full',
    RELAY_ACCEPTANCE_SIM_URL: 'postgres://relay_sim:fiction@trial.example.test/relay_test_acceptance?sslmode=verify-full',
    RELAY_ACCEPTANCE_REGISTRY_URL: 'postgres://relay_registry:fiction@registry.example.test/relay_test_acceptance_ctl?sslmode=verify-full',
    RELAY_ACCEPTANCE_SIM_TOKEN: randomBytes(32).toString('hex'),
    RELAY_ACCEPTANCE_STORE_KEY: randomBytes(32).toString('base64'),
    RELAY_ACCEPTANCE_PROXY_CIDRS: '192.0.2.0/24',
  };
  const config = acceptanceConfig(trial);
  assert.equal(config.env, 'acceptance');
  assert.equal(config.database.owner, '');
  assert.equal(config.mailPort, 0);
  for (const change of [
    { RELAY_ENV: 'operating' },
    { RELAY_DATA_MODE: 'live' },
    { RELAY_ACCEPTANCE_OWNER_URL: 'forbidden' },
    { RELAY_ACCEPTANCE_PROXY_CIDRS: '0.0.0.0/0' },
    { RELAY_ACCEPTANCE_PROXY_CIDRS: '::/0' },
    { RELAY_ACCEPTANCE_APP_URL: trial.RELAY_ACCEPTANCE_APP_URL.replace('verify-full', 'disable') },
    { RELAY_ACCEPTANCE_REGISTRY_URL: trial.RELAY_ACCEPTANCE_REGISTRY_URL.replace('registry.example', 'trial.example') },
    { RELAY_ACCEPTANCE_SIM_URL: trial.RELAY_ACCEPTANCE_APP_URL },
    { PORT: '4311' },
  ])
    assert.throws(() => acceptanceConfig({ ...trial, ...change }));
});

test('the private U11 exercise stays in one demo, survives preparation twice and recovers exactly one order', async () => {
  const s = await createStack();
  try {
    const email = 'trial@relay.example.test';
    const password = randomBytes(20).toString('hex');
    const trial = { ...s.runtime.deps, config: { ...s.config, env: 'acceptance' as const } };
    await assert.rejects(prepareReviewer(s.runtime.deps, email, password, true));
    await assert.rejects(prepareReviewer(trial, 'outside@example.test', password, true));
    const demo = await prepareReviewer(trial, email, password, true);
    assert.equal(demo.created, true);
    assert.equal((await prepareReviewer(trial, email, password, true)).created, false);
    await s.drain();
    const signin = await s.http('POST', '/api/v1/auth/signin', { body: { email, password } });
    assert.equal(signin.status, 200);
    const auth = { token: signin.body.token };
    const path = `/api/v1/locations/${demo.locationId}`;
    const board = async () => (await s.get(auth, `${path}/board`)).orders.map((o: any) => o.displayReference).sort();
    assert.deepEqual(await board(), ['101', '102']);
    const issues = (await s.get(auth, `${path}/exceptions?status=open`)).exceptions;
    assert.equal(issues.length, 1);
    assert.equal(issues[0].orderReference, '103');
    assert.equal(issues[0].jobState, 'needs_review');
    await s.cmd(auth, demo.locationId, 'pos.retryJob', { jobId: issues[0].sourceId });
    assert.deepEqual(await board(), ['101', '102']);
    await s.drain();
    assert.deepEqual(await board(), ['101', '102', '103']);
    assert.equal((await s.get(auth, `${path}/exceptions?status=open`)).exceptions.length, 0);
    await prepareReviewer(trial, email, password, true);
    await s.drain();
    assert.deepEqual(await board(), ['101', '102', '103']);
  } finally {
    await s.close();
  }
});

test('acceptance readiness follows the recovery registry and the exact operations ledger after boot', async () => {
  const s = await createStack();
  try {
    const api = await buildApi({
      ...s.runtime.deps,
      config: { ...s.config, env: 'acceptance' },
      checkAcceptance: acceptanceProbe(s.runtime.pool, s.runtime.registry),
    });
    const control = makePool(s.config.database.control, 1);
    try {
      const ready = () => api.app.inject({ method: 'GET', url: '/api/v1/health/ready' });
      const checkDown = async () => {
        const response = await ready();
        assert.equal(response.statusCode, 503);
        assert.deepEqual(response.json(), { status: 'not_ready' });
        assert.equal((await api.app.inject({ method: 'GET', url: '/api/v1/health/live' })).statusCode, 200);
      };
      const first = await ready();
      assert.equal(first.statusCode, 200);
      assert.ok(first.json().migrations >= 17);
      await control.query('ALTER TABLE authority_registry RENAME TO unavailable_registry');
      await checkDown();
      await control.query('ALTER TABLE unavailable_registry RENAME TO authority_registry');
      assert.equal((await ready()).statusCode, 200);
      const { name, checksum } = (await s.sql('SELECT name, checksum FROM schema_migrations ORDER BY name DESC LIMIT 1'))[0];
      await s.owner.query("UPDATE schema_migrations SET checksum='different' WHERE name=$1", [name]);
      await checkDown();
      await s.owner.query('UPDATE schema_migrations SET checksum=$1 WHERE name=$2', [checksum, name]);
      assert.equal((await ready()).statusCode, 200);
    } finally {
      await control.end();
      await api.close();
    }
  } finally {
    await s.close();
  }
});

test('the acceptance migration lock and live order listener require direct Neon connections', () => {
  for (const role of ['relay_owner', 'relay_app'] as const) {
    const env = { RELAY_ENV: 'acceptance', RELAY_DATA_MODE: 'synthetic' };
    const key = role === 'relay_owner' ? 'RELAY_ACCEPTANCE_OWNER_URL' : 'RELAY_ACCEPTANCE_APP_URL';
    const endpoint = `postgres://${role}:fiction@ep-trial.us-east-1.aws.neon.tech/relay_test_acceptance?sslmode=verify-full`;
    assert.equal(database({ ...env, [key]: endpoint }, role), endpoint);
    assert.throws(() => database({ ...env, [key]: endpoint.replace('ep-trial.', 'ep-trial-pooler.') }, role), /direct/i);
  }
});

test('the trial requires the application role and active row policies on restaurant tables', async () => {
  const s = await createStack();
  try {
    const probe = acceptanceProbe(s.runtime.pool, s.runtime.registry);
    assert.ok((await probe()) >= 17);
    await assert.rejects(acceptanceProbe(s.owner, s.runtime.registry)(), /isolation/);
    // Readiness must catch a new tenant table that has not finished its policy setup.
    await s.owner.query('CREATE TABLE public.trial_notes (business_id uuid, note text)');
    await assert.rejects(probe(), /isolation/);
    await s.owner.query('ALTER TABLE public.trial_notes ENABLE ROW LEVEL SECURITY');
    await s.owner.query('CREATE POLICY tenant_scope ON public.trial_notes USING (business_id = relay_business())');
    assert.ok((await probe()) >= 17);
  } finally {
    await s.close();
  }
});

// Hosting guardrails run against disposable, local databases only.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { acceptanceConfig } from '../../src/acceptance/config.ts';
import { prepareReviewer } from '../../src/acceptance/reviewer.ts';
import { buildApi } from '../../src/api/server.ts';
import { loadConfig } from '../../src/config.ts';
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

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { trialWindow } from './window.mjs';

const start = Date.UTC(2026, 11, 27, 14, 30);
const hours = 3_600_000;
const env = {
  RELAY_ENV: 'acceptance', RELAY_DATA_MODE: 'synthetic',
  RELAY_ACCEPTANCE_COMMIT: 'a'.repeat(40), RENDER_GIT_COMMIT: 'a'.repeat(40),
  RELAY_ACCEPTANCE_UNTIL: new Date(start + 72 * hours).toISOString(),
};

test('a restart uses the original deadline and cannot extend the trial', () => {
  assert.equal(trialWindow(env, start), 72 * hours);
  assert.equal(trialWindow(env, start + 71 * hours), hours);
  assert.throws(() => trialWindow(env, start + 72 * hours));
  assert.throws(() => trialWindow(env, start - 1));
});

test('no other revision, live configuration, operator access or ambiguous date is accepted', () => {
  for (const delta of [
    { RELAY_ENV: 'operating' }, { RELAY_DATA_MODE: 'live' }, { RELAY_ACCEPTANCE_OWNER_URL: 'do-not-log' },
    { RELAY_REVIEW_PASSWORD: 'do-not-log' }, { RENDER_GIT_COMMIT: 'b'.repeat(40) },
    { RENDER_GIT_COMMIT: '', RELAY_ACCEPTANCE_COMMIT: '' }, { RELAY_ACCEPTANCE_UNTIL: undefined },
    { RELAY_ACCEPTANCE_UNTIL: '2026-12-29' }, { RELAY_ACCEPTANCE_UNTIL: '2026-12-29T00:00:00' },
  ]) assert.throws(() => trialWindow({ ...env, ...delta }, start));
});

test('the entry point refuses an expired deployment before any database access and hides secrets', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('render.mjs', import.meta.url))], {
    env: { ...env, RELAY_ACCEPTANCE_UNTIL: '2000-01-01T00:00:00.000Z', RELAY_ACCEPTANCE_APP_URL: 'do-not-log' },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /window/);
  assert.doesNotMatch(result.stderr + result.stdout, /do-not-log|postgres|Missing/);
});

test('the deployment build stops before install if the pin is missing or changed', async () => {
  const { readFile } = await import('node:fs/promises');
  const target = JSON.parse(await readFile(new URL('service.json', import.meta.url), 'utf8'));
  assert.equal(target.autoDeploy, 'no');
  assert.equal(target.healthCheckPath, '/api/v1/health/ready');
  assert.equal(target.startCommand, 'node ops/acceptance/render.mjs');
  assert.equal(target.envVars.find(({ key }) => key === 'RELAY_DATA_MODE')?.value, 'synthetic');
  // Stub npm. No package install or network access in this check.
  const build = (values) => spawnSync('/bin/sh', ['-c', 'npm() { echo called; }; ' + target.buildCommand], { env: values, encoding: 'utf8' });
  for (const values of [{}, { ...env, RENDER_GIT_COMMIT: 'b'.repeat(40) }]) {
    const result = build(values);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  assert.equal(build(env).stdout, 'called\n');
});

test('public smoke checks stop on a different host or a non-trial response', () => {
  const entry = new URL('smoke.mjs', import.meta.url).href;
  const run = (origin, real) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    process.argv[2] = ${JSON.stringify(origin)};
    globalThis.fetch = async (url, options) => {
      if (options.redirect !== 'error') throw Error();
      const data = url.endsWith('/live') ? {status:'ok'} : url.endsWith('/ready') ? {status:'ready',migrations:17} :
        {environment:{name:'acceptance',synthetic:true},provider:{real:${real},name:'simulated'},email:{available:false},developmentControls:false};
      return Response.json(data);
    };
    await import(${JSON.stringify(entry)});
  `], { encoding: 'utf8', timeout: 5000 });
  const trial = 'https://relay-acceptance-api.onrender.com';
  assert.equal(run(trial, false).status, 0);
  assert.equal(run(trial, true).status, 1);
  assert.equal(run(trial + '.example.test', false).status, 1);
  assert.equal(run('http://relay-acceptance-api.onrender.com', false).status, 1);
});

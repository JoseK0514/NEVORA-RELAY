// Public, read-only probes. Never supply credentials or follow a redirect to another environment.
import assert from 'node:assert/strict';

const origin = process.argv[2];
if (!/^https:\/\/relay-acceptance-api(?:-[a-z0-9]+)?\.onrender\.com$/.test(origin ?? '')) {
  throw new Error('Provide the verified Render trial origin only.');
}
async function get(path) {
  const response = await fetch(origin + '/api/v1/' + path, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  return response.json();
}
try {
  const live = await get('health/live');
  assert.equal(live.status, 'ok');
  const ready = await get('health/ready');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.migrations, 17);
  const meta = await get('meta');
  assert.equal(meta.environment.name, 'acceptance');
  assert.equal(meta.environment.synthetic, true);
  assert.equal(meta.email.available, false);
  assert.equal(meta.developmentControls, false);
  assert.equal(meta.provider.real, false);
  assert.equal(meta.provider.name, 'simulated');
  console.log('Relay HTTPS checks passed. Synthetic acceptance, 17 migrations, simulator only, email off.');
} catch {
  console.error('Relay HTTPS checks failed. Keep trial access closed and inspect the deployment.');
  process.exitCode = 1;
}

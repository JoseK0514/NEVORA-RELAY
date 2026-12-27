// One API, a loopback-only simulated POS and the leased worker. No migration, seed or mail on boot.
import { buildApi } from '../api/server.ts';
import { buildRuntime } from '../compose.ts';
import { buildSimulator } from '../simulator/app.ts';
import { startWorker } from '../worker/loop.ts';
import { acceptanceConfig } from './config.ts';
import { acceptanceProbe } from './readiness.ts';

const config = acceptanceConfig(process.env);
const runtime = buildRuntime(config, { poolSize: 8 });
const checkAcceptance = acceptanceProbe(runtime.pool, runtime.registry);
await checkAcceptance();
const sim = await buildSimulator({ databaseUrl: config.database.sim, controlToken: config.simControlToken, background: true });
await sim.app.listen({ port: config.simPort, host: '127.0.0.1' });
const api = await buildApi({ ...runtime.deps, checkAcceptance, mail: null, logger: false, onInternalError: () => console.error('relay.acceptance.api.error') });
await api.hub.start();
const worker = startWorker(runtime.integration, {
  log: (event, meta) => {
    // Do not put order contents, email addresses, provider errors or keys into hosted logs.
    console.log(JSON.stringify({ event, outcome: meta?.outcome, type: meta?.type }));
  },
});
await api.app.listen({ host: '0.0.0.0', port: config.apiPort });
console.log('Relay acceptance ready · synthetic data · email off');
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await worker.stop();
  await sim.close();
  await api.close();
  await runtime.close();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

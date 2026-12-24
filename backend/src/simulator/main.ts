// Simulated POS process entry point. Synthetic provider for development only.
import { loadConfig } from '../config.ts';
import { buildSimulator } from './app.ts';

const config = loadConfig();
const sim = await buildSimulator({ databaseUrl: config.database.sim, controlToken: config.simControlToken, background: true });
await sim.app.listen({ port: config.simPort, host: '127.0.0.1' });
console.log(JSON.stringify({ time: new Date().toISOString(), service: 'simulated-pos', msg: 'listening', port: config.simPort, synthetic: true }));

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await sim.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

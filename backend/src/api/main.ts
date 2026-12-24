// API process entry point.
import { buildRuntime } from '../compose.ts';
import { loadConfig } from '../config.ts';
import { buildApi } from './server.ts';

const config = loadConfig();
const runtime = buildRuntime(config);
const api = await buildApi({ ...runtime.deps, simulatorClient: runtime.simulatorClient, logger: true });
await api.hub.start();
// Loopback by default. RELAY_API_HOST=0.0.0.0 lets a device on the same network reach a development machine.
await api.app.listen({ port: config.apiPort, host: process.env.RELAY_API_HOST ?? '127.0.0.1' });

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await api.close().catch(() => {});
  await runtime.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

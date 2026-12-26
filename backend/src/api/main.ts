// API process entry point.
import { serveMailbox } from '../app/mail.ts';
import { buildRuntime } from '../compose.ts';
import { loadConfig } from '../config.ts';
import { buildApi } from './server.ts';

const config = loadConfig();
const runtime = buildRuntime(config);
const api = await buildApi({ ...runtime.deps, simulatorClient: runtime.simulatorClient, logger: true, mail: runtime.mailbox });
await api.hub.start();
const mailbox = await serveMailbox(runtime.mailbox, config.mailPort);
// Loopback by default. RELAY_API_HOST=0.0.0.0 lets a device on the same network reach a development machine.
await api.app.listen({ port: config.apiPort, host: process.env.RELAY_API_HOST ?? '127.0.0.1' });

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  mailbox.close();
  await api.close().catch(() => {});
  await runtime.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

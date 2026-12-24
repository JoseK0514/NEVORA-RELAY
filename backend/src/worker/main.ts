// Worker process entry point.
import { buildRuntime } from '../compose.ts';
import { loadConfig } from '../config.ts';
import { startWorker } from './loop.ts';

const config = loadConfig();
const runtime = buildRuntime(config, { poolSize: 6 });
const worker = startWorker(runtime.integration, {
  reconcileEveryMs: Number(process.env.RELAY_RECONCILE_EVERY_MS ?? 60_000),
  log: (msg, extra) => console.log(JSON.stringify({ time: new Date().toISOString(), service: 'worker', msg, ...extra })),
});
console.log(JSON.stringify({ time: new Date().toISOString(), service: 'worker', msg: 'started', environment: config.environmentLabel }));

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await worker.stop();
  await runtime.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

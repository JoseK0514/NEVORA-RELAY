// Render-only launcher. Restrict the release and lifetime before loading any database clients.
// Provider suspension remains a separate operation. No migrations, reviewer or billing access.
import { trialWindow } from './window.mjs';

const remaining = trialWindow(process.env);
setTimeout(() => process.kill(process.pid, 'SIGTERM'), remaining - 15_000).unref();
// Close even a stalled startup, open event stream or hung worker at the deadline.
setTimeout(() => process.exit(1), remaining).unref();

try {
  const { checkGrants } = await import('./preflight.mjs');
  await checkGrants(process.env);
  await import('../../backend/src/acceptance/main.ts');
} catch (error) {
  // Do not print a connection URI, provider error, SQL or private environment value.
  const code = String(error?.code ?? '');
  console.error('Relay acceptance startup failed', /^[0-9A-Z_]{3,22}$/.test(code) ? code : 'STARTUP');
  process.exit(1);
}

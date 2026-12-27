// Deliberately independent of the local stack loader and its .local secrets.
// Only the acceptance entry points understand these names. They cannot launch operating.
import { isIP } from 'node:net';
import type { Config } from '../config.ts';

type Settings = Record<string, string | undefined>;

function required(env: Settings, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Missing ${key}`);
  return value;
}

function trial(env: Settings) {
  if (env.RELAY_ENV !== 'acceptance' || env.RELAY_DATA_MODE !== 'synthetic') throw new Error('Select acceptance and synthetic data explicitly.');
}

export function database(env: Settings, role: 'relay_owner' | 'relay_sim' | 'relay_app' | 'relay_registry'): string {
  trial(env);
  const key = `RELAY_ACCEPTANCE_${role.slice(6).toUpperCase()}_URL`;
  const raw = required(env, key);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid ${key}`);
  }
  const db = role === 'relay_registry' ? 'relay_test_acceptance_ctl' : 'relay_test_acceptance';
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.pathname !== `/${db}` ||
    url.username !== role ||
    !url.password ||
    !url.hostname.includes('.') ||
    isIP(url.hostname) ||
    url.hostname.endsWith('.localhost') ||
    url.search !== '?sslmode=verify-full' ||
    url.hash
  )
    throw new Error(`Wrong scope or TLS settings for ${key}`);
  // Neon transaction pooling cannot hold the migration lock or subscribe to the order stream.
  if (url.hostname.split('.')[0].toLowerCase().endsWith('-pooler')) throw new Error(`Use a direct database endpoint for ${key}`);
  return raw;
}

export function acceptanceConfig(env: Settings): Config {
  trial(env);
  if (env.RELAY_ACCEPTANCE_OWNER_URL) throw new Error('Remove migration access before starting the API.');
  const app = database(env, 'relay_app');
  const sim = database(env, 'relay_sim');
  const control = database(env, 'relay_registry');
  if (new URL(app).host !== new URL(sim).host || new URL(app).hostname === new URL(control).hostname) throw new Error('Use one trial database and a separate recovery instance.');
  const secretStoreKey = required(env, 'RELAY_ACCEPTANCE_STORE_KEY');
  const simControlToken = required(env, 'RELAY_ACCEPTANCE_SIM_TOKEN');
  if (Buffer.from(secretStoreKey, 'base64').length !== 32 || simControlToken.length < 32 || simControlToken === secretStoreKey) throw new Error('Invalid trial keys.');
  const trustedProxies = required(env, 'RELAY_ACCEPTANCE_PROXY_CIDRS')
    .split(',')
    .map((value) => value.trim());
  for (const entry of trustedProxies) {
    const [ip, bits, extra] = entry.split('/');
    const family = isIP(ip);
    if (!family || extra !== undefined || !/^[1-9][0-9]*$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)) {
      throw new Error('Supply explicit, verified ingress CIDRs.');
    }
  }
  const apiPort = Number(required(env, 'PORT'));
  if (!Number.isInteger(apiPort) || apiPort < 1024 || apiPort > 65535 || apiPort === 4311) throw new Error('Invalid trial port.');
  return {
    env: 'acceptance',
    trustedProxies,
    environmentLabel: 'Acceptance · synthetic data',
    database: { name: 'relay_test_acceptance', app, sim, control, owner: '' },
    apiPort,
    simPort: 4311,
    // The simulator and its signed callbacks stay inside this single-instance trial service.
    apiBaseUrl: `http://127.0.0.1:${apiPort}`,
    simBaseUrl: 'http://127.0.0.1:4311',
    secretStoreKey,
    simControlToken,
    sessionTtlHours: 12,
    trustedDeviceDays: 30,
    mailPort: 0,
    mailResendSeconds: 30,
    idleLockMinutes: 15,
    heartbeatMs: 10000,
    eventRetention: 5000,
    writerId: 'relay-acceptance-1',
  };
}

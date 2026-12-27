// Explicit environment selection. There is no fallback to a generic DATABASE_URL.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCAL = join(REPO_ROOT, '.local');

export type RelayEnv = 'development' | 'test' | 'acceptance' | 'operating';

export interface Config {
  env: RelayEnv;
  /** Label every client shows so synthetic data is never mistaken for an operating environment. */
  environmentLabel: string;
  database: { app: string; owner: string; sim: string; control: string; name: string };
  apiPort: number;
  simPort: number;
  apiBaseUrl: string;
  simBaseUrl: string;
  simControlToken: string;
  secretStoreKey: string;
  sessionTtlHours: number;
  /** How long a sign-in lasts on a device its owner asked to be remembered on. */
  trustedDeviceDays: number;
  /** Where the test mailbox answers, on loopback. */
  mailPort: number;
  /** How long to wait before the next code for the same address and purpose. */
  mailResendSeconds: number;
  idleLockMinutes: number;
  heartbeatMs: number;
  eventRetention: number;
  writerId: string;
  trustedProxies?: string[];
}

function localSecrets(): Record<string, string> {
  const file = join(LOCAL, 'secrets.env');
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2];
  }
  return out;
}

const SAFE_DB = /^relay_(dev|test_[a-z0-9_]{4,40})$/;

export function loadConfig(overrides: Partial<Record<string, string>> = {}): Config {
  const e = { ...localSecrets(), ...process.env, ...overrides } as Record<string, string | undefined>;
  const env = (e.RELAY_ENV ?? 'development') as RelayEnv;
  if (env === 'operating') {
    // Hosting, identity and a real provider are separately approved steps. Local identity,
    // the simulated POS and developer controls must never start in an operating configuration.
    throw new Error('RELAY_ENV=operating is not available in this build: no approved hosted identity, provider or environment exists.');
  }
  if (env !== 'development' && env !== 'test') throw new Error(`Unknown RELAY_ENV "${env}"`);
  const name = e.RELAY_DB_NAME ?? 'relay_dev';
  if (!SAFE_DB.test(name)) throw new Error(`Refusing database "${name}": only local relay_dev or relay_test_* targets are allowed.`);
  if (env === 'test' && !name.startsWith('relay_test_')) throw new Error('RELAY_ENV=test requires a relay_test_* database.');
  const host = e.RELAY_PG_HOST ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') throw new Error(`Refusing non-local database host "${host}".`);
  const port = Number(e.RELAY_PG_PORT ?? 54329);
  const need = (k: string): string => {
    const v = e[k];
    if (!v) throw new Error(`Missing ${k}. Run ./scripts/dev-up to create local development secrets.`);
    return v;
  };
  const url = (user: string, pw: string, db: string) => `postgres://${user}:${encodeURIComponent(pw)}@${host}:${port}/${db}`;
  const apiPort = Number(e.RELAY_API_PORT ?? 4310);
  const simPort = Number(e.RELAY_SIM_PORT ?? 4311);
  const controlName = name === 'relay_dev' ? 'relay_control_dev' : `${name}_ctl`.replace(/^relay_test_/, 'relay_test_');
  return {
    env,
    environmentLabel: env === 'test' ? 'Verification · synthetic data' : 'Development · synthetic data',
    database: {
      name,
      app: url('relay_app', need('RELAY_PG_APP_PASSWORD'), name),
      owner: url('relay_owner', need('RELAY_PG_OWNER_PASSWORD'), name),
      sim: url('relay_sim', need('RELAY_PG_SIM_PASSWORD'), name),
      control: url('relay_owner', need('RELAY_PG_OWNER_PASSWORD'), e.RELAY_CONTROL_DB_NAME ?? controlName),
    },
    apiPort,
    simPort,
    apiBaseUrl: e.RELAY_API_BASE_URL ?? `http://127.0.0.1:${apiPort}`,
    simBaseUrl: e.RELAY_SIM_BASE_URL ?? `http://127.0.0.1:${simPort}`,
    simControlToken: need('RELAY_SIM_CONTROL_TOKEN'),
    secretStoreKey: need('RELAY_SECRET_STORE_KEY'),
    sessionTtlHours: Number(e.RELAY_SESSION_TTL_HOURS ?? 12),
    trustedDeviceDays: Number(e.RELAY_TRUSTED_DEVICE_DAYS ?? 30),
    mailPort: Number(e.RELAY_MAIL_PORT ?? apiPort + 3),
    mailResendSeconds: Number(e.RELAY_MAIL_RESEND_SECONDS ?? 30),
    idleLockMinutes: Number(e.RELAY_IDLE_LOCK_MINUTES ?? 15),
    heartbeatMs: Number(e.RELAY_HEARTBEAT_MS ?? 10000),
    eventRetention: Number(e.RELAY_EVENT_RETENTION ?? 5000),
    writerId: e.RELAY_WRITER_ID ?? 'central-local-1',
  };
}

// Project-owned local PostgreSQL cluster for RELAY development and verification.
// It never touches a system or shared database: its own data directory, its own port.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LOCAL = join(ROOT, '.local');
export const PG_DATA = process.env.RELAY_PG_DATA ?? join(LOCAL, 'pg');
export const PG_PORT = Number(process.env.RELAY_PG_PORT ?? 54329);
export const SECRETS_FILE = join(LOCAL, 'secrets.env');
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

export function findPgBin() {
  const candidates = [];
  if (process.env.RELAY_PG_BIN) candidates.push(process.env.RELAY_PG_BIN);
  const embedded = join(ROOT, 'backend', 'node_modules', '@embedded-postgres');
  if (existsSync(embedded)) {
    for (const d of readdirSync(embedded)) candidates.push(join(embedded, d, 'native', 'bin'));
  }
  for (const base of ['/usr/lib/postgresql', '/opt/homebrew/opt', '/usr/local/opt', '/opt/homebrew/Cellar', '/Applications/Postgres.app/Contents/Versions']) {
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base).sort().reverse()) {
      if (base.includes('postgresql') || d.startsWith('postgresql') || base.includes('Postgres.app')) {
        candidates.push(join(base, d, 'bin'));
      }
    }
  }
  for (const p of (process.env.PATH ?? '').split(':')) candidates.push(p);
  for (const c of candidates) {
    if (existsSync(join(c, 'initdb')) && existsSync(join(c, 'pg_ctl')) && existsSync(join(c, 'postgres'))) return c;
  }
  return null;
}

// PostgreSQL refuses to run as root (cloud containers); delegate to the postgres system user there.
function run(bin, args, opts = {}) {
  const exe = join(findPgBinOrThrow(), bin);
  if (isRoot) return spawnSync('runuser', ['-u', 'postgres', '--', exe, ...args], { encoding: 'utf8', ...opts });
  return spawnSync(exe, args, { encoding: 'utf8', ...opts });
}

function findPgBinOrThrow() {
  const b = findPgBin();
  if (!b) throw new Error('No PostgreSQL binaries found. Run ./scripts/doctor for options.');
  return b;
}

export function loadSecrets() {
  if (!existsSync(SECRETS_FILE)) return null;
  const out = {};
  for (const line of readFileSync(SECRETS_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function ensureSecrets() {
  let s = loadSecrets();
  if (s) return s;
  mkdirSync(LOCAL, { recursive: true });
  const gen = () => randomBytes(24).toString('base64url');
  s = {
    RELAY_PG_ADMIN_PASSWORD: gen(),
    RELAY_PG_OWNER_PASSWORD: gen(),
    RELAY_PG_APP_PASSWORD: gen(),
    RELAY_PG_SIM_PASSWORD: gen(),
    RELAY_SIM_CONTROL_TOKEN: gen(),
    RELAY_SECRET_STORE_KEY: randomBytes(32).toString('base64'),
  };
  writeFileSync(SECRETS_FILE, `${Object.entries(s).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
  chmodSync(SECRETS_FILE, 0o600);
  return s;
}

export function isRunning() {
  if (!existsSync(join(PG_DATA, 'PG_VERSION'))) return false;
  const r = run('pg_ctl', ['-D', PG_DATA, 'status']);
  return r.status === 0;
}

function psqlAdmin(sql, db = 'postgres') {
  const s = ensureSecrets();
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'lib', 'pg-admin.mjs'), db, sql], {
    encoding: 'utf8',
    env: { ...process.env, PGPASSWORD: s.RELAY_PG_ADMIN_PASSWORD, RELAY_PG_PORT: String(PG_PORT) },
  });
  if (r.status !== 0) throw new Error(`admin SQL failed: ${(r.stderr ?? '').trim()}`);
  return (r.stdout ?? '').trim();
}

export function ensureCluster() {
  const s = ensureSecrets();
  if (!existsSync(join(PG_DATA, 'PG_VERSION'))) {
    mkdirSync(PG_DATA, { recursive: true });
    const pwFile = join(LOCAL, '.pg-admin-pw');
    writeFileSync(pwFile, `${s.RELAY_PG_ADMIN_PASSWORD}\n`, { mode: 0o600 });
    if (isRoot) {
      execFileSync('chown', ['-R', 'postgres', PG_DATA]);
      execFileSync('chown', ['postgres', pwFile]);
      // The postgres user must be able to traverse to the data directory.
      let p = dirname(PG_DATA);
      while (p !== '/' && p.length > 1) {
        execFileSync('chmod', ['o+x', p]);
        p = dirname(p);
      }
    }
    const r = run('initdb', ['-D', PG_DATA, '-U', 'relay_admin', '--pwfile', pwFile, '--auth-local=scram-sha-256', '--auth-host=scram-sha-256', '-E', 'UTF8', '--locale=C']);
    execFileSync('rm', ['-f', pwFile]);
    if (r.status !== 0) throw new Error(`initdb failed: ${r.stderr}`);
  }
  if (!isRunning()) {
    const sockDir = isRoot ? '/tmp' : LOCAL;
    const r = run('pg_ctl', ['-D', PG_DATA, '-l', join(PG_DATA, 'server.log'), '-w', '-t', '60', '-o', `-p ${PG_PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${sockDir} -c max_connections=120`, 'start']);
    if (r.status !== 0) throw new Error(`pg_ctl start failed: ${r.stdout} ${r.stderr}`);
  }
  const lit = (v) => `'${v.replace(/'/g, "''")}'`;
  for (const [role, pw, extra] of [
    ['relay_owner', s.RELAY_PG_OWNER_PASSWORD, 'NOSUPERUSER NOCREATEDB NOCREATEROLE'],
    ['relay_app', s.RELAY_PG_APP_PASSWORD, 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'],
    ['relay_sim', s.RELAY_PG_SIM_PASSWORD, 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'],
  ]) {
    const exists = psqlAdmin(`SELECT 1 FROM pg_roles WHERE rolname = ${lit(role)}`);
    // Two programs may do this at once on a new cluster: whoever comes second finds it there.
    if (!exists) psqlAdmin(`DO $do$ BEGIN CREATE ROLE ${role} LOGIN ${extra} PASSWORD ${lit(pw)}; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $do$`);
  }
  return s;
}

const SAFE_DB = /^relay_(dev|control_dev|test_[a-z0-9_]{4,40})$/;

export function ensureDatabase(name) {
  if (!SAFE_DB.test(name)) throw new Error(`Refusing to manage database "${name}": not a RELAY local development or test name.`);
  if (!psqlAdmin(`SELECT 1 FROM pg_database WHERE datname = '${name}'`)) {
    psqlAdmin(`CREATE DATABASE ${name} OWNER relay_owner`);
    psqlAdmin('REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT CONNECT ON DATABASE ' + name + ' TO relay_app, relay_sim', name);
    // The simulated provider owns its own schema; RELAY runtime roles get nothing in it.
    if (!name.includes('control')) psqlAdmin('CREATE SCHEMA IF NOT EXISTS simpos AUTHORIZATION relay_sim', name);
    return true;
  }
  return false;
}

export function dropDatabase(name) {
  if (!/^relay_test_[a-z0-9_]{4,40}$/.test(name) && !(process.env.RELAY_ALLOW_DEV_RESET === 'yes' && /^relay_(dev|control_dev)$/.test(name))) {
    throw new Error(`Refusing to drop database "${name}".`);
  }
  psqlAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}

/** True when this PostgreSQL installation includes pg_dump and pg_restore (the project-local macOS copy does not). */
export function canDump() {
  const bin = findPgBin();
  return Boolean(bin && existsSync(join(bin, 'pg_dump')) && existsSync(join(bin, 'pg_restore')));
}

/**
 * Copies one stopped RELAY test database into a new, isolated one (PostgreSQL template copy).
 * The source must have no open connections. Used as the backup and restore step of the recovery
 * drill where pg_dump is not available.
 */
export function copyDatabase(source, target) {
  for (const n of [source, target]) if (!/^relay_test_[a-z0-9_]{4,40}$/.test(n)) throw new Error(`Refusing to copy database "${n}".`);
  psqlAdmin(`CREATE DATABASE ${target} TEMPLATE ${source} OWNER relay_owner`);
  psqlAdmin(`GRANT CONNECT ON DATABASE ${target} TO relay_app, relay_sim`);
}

/**
 * Logical backup of one RELAY test database, returned as bytes (pg_dump custom format).
 * Used by the recovery drill; refuses anything that is not a disposable test database.
 */
export function dumpDatabase(name) {
  if (!/^relay_test_[a-z0-9_]{4,40}$/.test(name)) throw new Error(`Refusing to dump database "${name}".`);
  const s = ensureSecrets();
  const r = run('pg_dump', ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'relay_admin', '-Fc', name], {
    encoding: 'buffer',
    maxBuffer: 512 * 1024 * 1024,
    env: { ...process.env, PGPASSWORD: s.RELAY_PG_ADMIN_PASSWORD },
  });
  if (r.status !== 0) throw new Error(`pg_dump failed: ${String(r.stderr ?? '').trim()}`);
  return r.stdout;
}

/** Restores a backup made by dumpDatabase into a new, isolated test database. */
export function restoreDatabase(name, dump) {
  if (!/^relay_test_[a-z0-9_]{4,40}$/.test(name)) throw new Error(`Refusing to restore into database "${name}".`);
  const s = ensureSecrets();
  psqlAdmin(`CREATE DATABASE ${name} OWNER relay_owner`);
  const r = run('pg_restore', ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'relay_admin', '-d', name, '--exit-on-error'], {
    encoding: 'buffer',
    input: dump,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PGPASSWORD: s.RELAY_PG_ADMIN_PASSWORD },
  });
  if (r.status !== 0) throw new Error(`pg_restore failed: ${String(r.stderr ?? '').trim()}`);
  psqlAdmin(`GRANT CONNECT ON DATABASE ${name} TO relay_app, relay_sim`);
}

/**
 * Makes the PIN sessions of one paired device look unused for 20 minutes, as on a kitchen screen that
 * was left alone. Used by the UI tests; refuses anything that is not a disposable test database.
 * Returns how many sessions there were.
 */
export function ageSessions(name, deviceLabel) {
  if (!/^relay_test_[a-z0-9_]{4,40}$/.test(name)) throw new Error(`Refusing to change sessions in database "${name}".`);
  const label = `'${String(deviceLabel).replace(/'/g, "''")}'`;
  const aged = psqlAdmin(
    `WITH aged AS (UPDATE sessions s SET last_active_at = now() - interval '20 minutes' FROM devices d
       WHERE d.id = s.device_id AND d.label = ${label} AND s.kind = 'pin' AND s.revoked_at IS NULL RETURNING s.id)
     SELECT count(*) FROM aged`,
    name,
  );
  return Number(aged);
}

/**
 * Puts one location of a disposable test database into recovery with the server's own coordinator, as
 * after a restore from a backup. Used by the iOS UI tests, so somebody can review it on the screen.
 */
export async function beginTestRecovery(name, control, locationId) {
  for (const db of [name, control]) if (!/^relay_test_[a-z0-9_]{4,40}$/.test(db)) throw new Error(`Refusing to begin a recovery in database "${db}".`);
  const { beginRecovery, openRegistry } = await import('../../backend/src/app/recovery.ts');
  const registry = openRegistry(urls(control).owner);
  try {
    return await beginRecovery(urls(name).owner, registry, {
      locationId,
      fencingEvidence: 'UI test on a disposable database: nothing was restored and no other writer exists.',
      reason: 'UI test of the recovery screen',
    });
  } finally {
    await registry.close();
  }
}

export function listDatabases(prefix) {
  return psqlAdmin(`SELECT datname FROM pg_database WHERE datname LIKE '${prefix}%'`).split('\n').filter(Boolean);
}

export function stopCluster() {
  if (!isRunning()) return false;
  const r = run('pg_ctl', ['-D', PG_DATA, '-m', 'fast', '-w', 'stop']);
  if (r.status !== 0) throw new Error(`pg_ctl stop failed: ${r.stderr}`);
  return true;
}

export function urls(db, secrets = loadSecrets()) {
  const mk = (user, pw) => `postgres://${user}:${encodeURIComponent(pw)}@127.0.0.1:${PG_PORT}/${db}`;
  return {
    owner: mk('relay_owner', secrets.RELAY_PG_OWNER_PASSWORD),
    app: mk('relay_app', secrets.RELAY_PG_APP_PASSWORD),
    sim: mk('relay_sim', secrets.RELAY_PG_SIM_PASSWORD),
  };
}

// CLI: node scripts/lib/pg.mjs <up|down|status|bin>
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  try {
    if (cmd === 'up') {
      ensureCluster();
      console.log(`PostgreSQL ready on 127.0.0.1:${PG_PORT} (data: ${PG_DATA})`);
    } else if (cmd === 'down') {
      console.log(stopCluster() ? 'PostgreSQL stopped.' : 'PostgreSQL was not running.');
    } else if (cmd === 'status') {
      console.log(isRunning() ? 'running' : 'stopped');
    } else if (cmd === 'bin') {
      console.log(findPgBin() ?? '');
    } else {
      console.error('usage: pg.mjs up|down|status|bin');
      process.exit(2);
    }
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(1);
  }
}

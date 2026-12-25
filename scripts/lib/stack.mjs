// Starts and stops the local RELAY development stack: project-owned PostgreSQL, the Simulated POS,
// the API and the worker. Only processes recorded in .local/run are ever stopped.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureCluster, ensureDatabase, findPgBin, isRunning, LOCAL, loadSecrets, PG_PORT, ROOT, stopCluster } from './pg.mjs';

export const BACKEND = join(ROOT, 'backend');
// A second stack beside the development one (the web checks run several at once) has a name of its
// own, so each keeps its own pid files and logs and none stops another's processes.
const NAME = process.env.RELAY_STACK ?? '';
if (NAME && !/^[a-z0-9-]{1,24}$/.test(NAME)) throw new Error(`RELAY_STACK is a short name in small letters, not "${NAME}".`);
const RUN = join(LOCAL, NAME ? `run-${NAME}` : 'run');
const LOGS = join(LOCAL, NAME ? `logs-${NAME}` : 'logs');
export const API_PORT = Number(process.env.RELAY_API_PORT ?? 4310);
export const SIM_PORT = Number(process.env.RELAY_SIM_PORT ?? 4311);
const SERVICES = [
  { name: 'simpos', entry: 'src/simulator/main.ts', health: `http://127.0.0.1:${SIM_PORT}/health` },
  { name: 'api', entry: 'src/api/main.ts', health: `http://127.0.0.1:${API_PORT}/api/v1/health/ready` },
  { name: 'worker', entry: 'src/worker/main.ts', health: null },
];

export const say = (msg) => console.log(msg);

export function nodeOk() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 18);
}

function pidOf(name) {
  const f = join(RUN, `${name}.pid`);
  if (!existsSync(f)) return null;
  const pid = Number(readFileSync(f, 'utf8').trim());
  if (!pid) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    rmSync(f, { force: true });
    return null;
  }
}

async function healthy(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return r.status === 200;
  } catch {
    return false;
  }
}

async function waitHealthy(name, url, seconds = 30) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (await healthy(url)) return;
    if (!pidOf(name)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${name} did not become healthy. See ${join(LOGS, `${name}.log`)}`);
}

export function ensurePostgresBinaries() {
  if (findPgBin()) return;
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    say('No PostgreSQL found on this Mac. Installing a project-local copy into backend/node_modules (no system changes)…');
    const r = spawnSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', '@embedded-postgres/darwin-arm64@17.12.0-beta.19'], { cwd: BACKEND, stdio: 'inherit' });
    if (r.status === 0 && findPgBin()) return;
  }
  throw new Error('PostgreSQL binaries were not found. Run ./scripts/doctor for options.');
}

export function ensureDependencies() {
  if (!existsSync(join(BACKEND, 'node_modules', 'fastify'))) {
    say('Installing backend dependencies…');
    const r = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: BACKEND, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('npm ci failed.');
  }
}

// Which databases the stack runs on. The default is the development pair; the UI test runner
// points the same services at a disposable relay_test_* pair so it never touches development data.
let databaseEnv = {};

function runNode(args, opts = {}) {
  return spawnSync(process.execPath, args, { cwd: BACKEND, stdio: 'inherit', env: { ...process.env, RELAY_ENV: 'development', ...databaseEnv }, ...opts });
}

/** The hour of the day furthest from now in the seeded restaurant's time zone, as "HH:00". */
export function farDayCutoff(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
  return `${String((hour + 12) % 24).padStart(2, '0')}:00`;
}

export async function up({ seed = true, database = 'relay_dev', controlDatabase = 'relay_control_dev' } = {}) {
  if (!nodeOk()) throw new Error(`Node 22.18 or newer is required (found ${process.versions.node}).`);
  if (database !== 'relay_dev' && !/^relay_test_[a-z0-9_]{4,40}$/.test(database)) throw new Error(`Refusing to run on database "${database}".`);
  databaseEnv = database === 'relay_dev' ? {} : { RELAY_DB_NAME: database, RELAY_CONTROL_DB_NAME: controlDatabase };
  ensureDependencies();
  ensurePostgresBinaries();
  ensureCluster();
  ensureDatabase(database);
  ensureDatabase(controlDatabase);
  if (runNode(['scripts/migrate.ts']).status !== 0) throw new Error('Database migration failed.');
  mkdirSync(RUN, { recursive: true });
  mkdirSync(LOGS, { recursive: true });
  for (const s of SERVICES) await startService(s.name);
  if (seed && runNode(['scripts/seed.ts']).status !== 0) throw new Error('Seeding synthetic fixtures failed.');
}

/** Starts one service of the stack if it is not already running, and waits until it is healthy. */
export async function startService(name) {
  const s = SERVICES.find((x) => x.name === name);
  if (!s) throw new Error(`Unknown service ${name}`);
  if (pidOf(s.name)) return;
  // Another stack on this port would answer in its place, with its own data, until it stops.
  if (s.health && (await healthy(s.health))) throw new Error(`Another server already answers at ${s.health}. Stop it, or choose other ports.`);
  mkdirSync(RUN, { recursive: true });
  mkdirSync(LOGS, { recursive: true });
  const log = openSync(join(LOGS, `${s.name}.log`), 'a');
  const child = spawn(process.execPath, [s.entry], { cwd: BACKEND, detached: true, stdio: ['ignore', log, log], env: { ...process.env, RELAY_ENV: 'development', ...databaseEnv } });
  writeFileSync(join(RUN, `${s.name}.pid`), `${child.pid}\n`);
  child.unref();
  if (s.health) await waitHealthy(s.name, s.health);
}

/** Stops one service this stack started (found by its pid file). Returns false if it was not running. */
export async function stopService(name) {
  const pid = pidOf(name);
  if (!pid) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
  const until = Date.now() + 8000;
  while (Date.now() < until && pidOf(name)) await new Promise((r) => setTimeout(r, 150));
  if (pidOf(name)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  rmSync(join(RUN, `${name}.pid`), { force: true });
  return true;
}

export async function down({ keepDatabase = false } = {}) {
  for (const s of [...SERVICES].reverse()) {
    if (await stopService(s.name)) say(`Stopped ${s.name}.`);
  }
  if (!keepDatabase && stopCluster()) say('Stopped the project PostgreSQL.');
}

export async function status() {
  const out = { postgres: isRunning() ? `running on 127.0.0.1:${PG_PORT}` : 'stopped' };
  for (const s of SERVICES) {
    const pid = pidOf(s.name);
    out[s.name] = pid ? (s.health ? ((await healthy(s.health)) ? `healthy (pid ${pid})` : `starting or unhealthy (pid ${pid})`) : `running (pid ${pid})`) : 'stopped';
  }
  return out;
}

export { loadSecrets, runNode };

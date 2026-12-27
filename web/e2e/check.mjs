#!/usr/bin/env node
// Every web check with one command: type check, unit tests, build, then the browser runs side by
// side, each on its own ports and its own disposable database.
//
//   npm run check                      everything
//   npm run check -- joined demo       only these browser runs, after the quick checks
//
// RELAY_PG_PORT      the project's PostgreSQL (default 54329). It is started if it is not running,
//                    and stopped again only if this started it.
// RELAY_CHECK_PORT   the first of the ports used, twenty for each run (default 4400).
// RELAY_CHECK_JOBS   browser runs at the same time (default: one for each processor but one, at least two).
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCluster, isRunning, LOCAL, PG_DATA, PG_PORT, stopCluster } from '../../scripts/lib/pg.mjs';
import { ensureDependencies, ensurePostgresBinaries } from '../../scripts/lib/stack.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOGS = join(LOCAL, 'web-check');
// The longest first, so the short ones fill the gaps.
const RUNS = ['layout', 'spanish', 'owner-day', 'owner-stock', 'states', 'feedback', 'kitchen', 'demo', 'changes', 'joined', 'account', 'legal', 'smoke', 'kitchen-release'];
/** The same run on the release build, which is what a restaurant would get. The others need the testing tools. */
const ON_RELEASE = '-release';
const FIRST_PORT = Number(process.env.RELAY_CHECK_PORT ?? 4400);
const JOBS = Number(process.env.RELAY_CHECK_JOBS) || Math.max(2, availableParallelism() - 1);

const running = new Set();
let stopping = false;

/** Runs one program with its output in a file, and says how it went. */
function step(name, command, args, env = {}) {
  const started = Date.now();
  const file = join(LOGS, `${name}.log`);
  const out = openSync(file, 'w');
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: WEB, env: { ...process.env, ...env }, stdio: ['ignore', out, out] });
    running.add(child);
    const done = (code) => {
      running.delete(child);
      closeSync(out);
      const log = readFileSync(file, 'utf8');
      const verdict = log.match(/^Passed: \d+ checks/m)?.[0] ?? log.match(/^(?:#|ℹ) pass \d+/m)?.[0].replace(/^\S+ /, '') ?? '';
      const ok = code === 0;
      console.log(`${ok ? 'ok    ' : 'FAILED'} ${name.padEnd(12)} ${`${Math.round((Date.now() - started) / 1000)}s`.padStart(5)}  ${ok ? verdict : `see ${file}`}`);
      if (!ok && !stopping) console.log(log.trimEnd().split('\n').slice(-25).map((line) => `         ${line}`).join('\n'));
      resolve(ok);
    };
    child.once('error', () => done(1));
    child.once('exit', (code) => done(code));
  });
}

/** This checkout's own PostgreSQL and no other: a port that answers for someone else's is refused, not used. */
async function ownCluster() {
  if (isRunning()) {
    const port = Number(readFileSync(join(PG_DATA, 'postmaster.pid'), 'utf8').split('\n')[3]);
    if (port !== PG_PORT) throw new Error(`This checkout's PostgreSQL runs on port ${port}, not ${PG_PORT}. Set RELAY_PG_PORT=${port}.`);
    ensureCluster();
    return false;
  }
  const taken = await new Promise((resolve) => {
    const socket = connect(PG_PORT, '127.0.0.1');
    const answer = (is) => {
      socket.destroy();
      resolve(is);
    };
    socket.once('connect', () => answer(true)).once('error', () => answer(false));
  });
  if (taken) throw new Error(`Port ${PG_PORT} belongs to another PostgreSQL. Set RELAY_PG_PORT to a free port.`);
  ensureCluster();
  return true;
}

const npm = (name, script) => step(name, 'npm', ['run', '--silent', script]);

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !RUNS.includes(name));
if (unknown.length) {
  console.error(`There is no browser run called ${unknown.join(' or ')}. Choose from ${RUNS.join(', ')}.`);
  process.exit(2);
}

mkdirSync(LOGS, { recursive: true });
const began = Date.now();
let startedCluster = false;
// Each run puts its own servers away when it is told to stop; nothing else is touched.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    for (const child of running) child.kill('SIGTERM');
  });
}

/** Two builds: the release, which must carry no testing tools, and the one most browser runs use. */
const build = (name, ...args) => step(name, process.execPath, [join('node_modules', 'vite', 'bin', 'vite.js'), 'build', ...args]);
let passed = (await Promise.all([npm('types', 'typecheck'), npm('unit', 'test'), build('build'), build('build-dev', '--mode', 'development')])).every(Boolean);
if (passed && !stopping) passed = await step('release', process.execPath, [join('e2e', 'release.mjs')]);
if (passed && !stopping) {
  try {
    ensureDependencies();
    ensurePostgresBinaries();
    // Once, before the runs: two of them creating the same cluster and roles would collide.
    startedCluster = await ownCluster();
    const queue = RUNS.filter((name) => wanted.length === 0 || wanted.includes(name)).map((name) => {
      const port = FIRST_PORT + RUNS.indexOf(name) * 20;
      return () => step(name, process.execPath, [join('e2e', `${name.replace(ON_RELEASE, '')}.e2e.mjs`)], { ...(name.endsWith(ON_RELEASE) ? { RELAY_WEB_BUILD: 'release' } : {}), RELAY_STACK: `check-${name}`, RELAY_API_PORT: `${port}`, RELAY_SIM_PORT: `${port + 1}`, RELAY_WEB_PORT: `${port + 2}` });
    });
    const worker = async () => {
      for (let next = queue.shift(); next && !stopping; next = queue.shift()) passed = (await next()) && passed;
    };
    await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, worker));
  } catch (error) {
    console.error(error.message);
    passed = false;
  } finally {
    if (startedCluster) stopCluster();
  }
}
console.log(`\n${passed && !stopping ? 'Every web check passed' : 'The web checks did not pass'} (${Math.round((Date.now() - began) / 1000)}s). Logs: ${LOGS}`);
process.exitCode = passed && !stopping ? 0 : 1;

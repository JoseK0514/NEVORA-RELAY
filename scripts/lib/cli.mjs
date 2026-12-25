// Entry point behind the root scripts.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DEMO_NEEDS_GB, freeGigabytes, runDemo, simulators } from './demo.mjs';
import { dropDatabase, ensureCluster, findPgBin, LOCAL, PG_PORT, ROOT } from './pg.mjs';
import { API_PORT, BACKEND, down, ensureDependencies, ensurePostgresBinaries, nodeOk, runNode, SIM_PORT, say, status, up } from './stack.mjs';

const [cmd, ...args] = process.argv.slice(2);
const has = (f) => args.includes(f);

function portFree(port) {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

function which(bin) {
  const r = spawnSync('which', [bin], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function doctor() {
  let bad = 0;
  const line = (ok, label, detail, fix) => {
    if (!ok) bad++;
    say(`${ok ? '  ok ' : ' FAIL'}  ${label}${detail ? ` — ${detail}` : ''}${!ok && fix ? `\n        fix: ${fix}` : ''}`);
  };
  const note = (label, detail) => say(` note  ${label}${detail ? ` — ${detail}` : ''}`);
  say('RELAY development environment\n');
  line(nodeOk(), 'Node.js', process.versions.node, 'install Node 22.18 or newer');
  line(existsSync(join(BACKEND, 'node_modules', 'fastify')), 'Backend dependencies', null, 'run ./scripts/dev-up (installs them) or: cd backend && npm ci');
  const pgBin = findPgBin();
  if (pgBin) line(true, 'PostgreSQL binaries', pgBin);
  else if (process.platform === 'darwin' && process.arch === 'arm64') note('PostgreSQL binaries', 'not found; ./scripts/dev-up installs a project-local copy (no system changes)');
  else line(false, 'PostgreSQL binaries', null, 'install PostgreSQL 16+ or set RELAY_PG_BIN to its bin directory');
  const st = await status();
  for (const [name, port] of [['PostgreSQL', PG_PORT], ['API', API_PORT], ['Simulated POS', SIM_PORT]]) {
    const key = name === 'PostgreSQL' ? 'postgres' : name === 'API' ? 'api' : 'simpos';
    const ours = st[key] !== 'stopped';
    const free = await portFree(port);
    line(ours || free, `Port ${port} (${name})`, ours ? st[key] : free ? 'free' : 'in use by another program', `stop the other program, or set RELAY_${key === 'postgres' ? 'PG' : key === 'api' ? 'API' : 'SIM'}_PORT`);
  }
  note('Worker', st.worker);
  line(!existsSync(join(LOCAL, 'secrets.env')) || (readFileSync(join(LOCAL, 'secrets.env'), 'utf8').length > 0), 'Local development secrets', existsSync(join(LOCAL, 'secrets.env')) ? '.local/secrets.env (not in Git)' : 'created on first ./scripts/dev-up');
  if (process.platform === 'darwin') {
    const xb = spawnSync('xcodebuild', ['-version'], { encoding: 'utf8' });
    if (xb.status === 0) {
      note('Xcode', xb.stdout.trim().split('\n')[0]);
      try {
        for (const { name, device, choice, family } of simulators()) {
          line(Boolean(device || choice), `Simulator "${name}"`, device ? 'ready' : choice ? `./scripts/demo creates it (${choice.type.name}, ${choice.runtime.name})` : `no runtime offers an ${family}`, 'install an iOS simulator runtime in Xcode: Settings, Components');
        }
      } catch (e) {
        line(false, 'iOS simulators', e.message.split('\n')[0], 'open Xcode once and let it finish installing');
      }
    } else line(false, 'Xcode', 'not found, and the iOS app needs it', 'install Xcode and open it once');
  } else {
    note('Xcode', 'not available on this system; the iOS app builds on macOS (GitHub Actions macOS runners in CI)');
  }
  const free = freeGigabytes();
  line(free >= 1, 'Free disk space', `${free.toFixed(1)} GB${process.platform === 'darwin' && free < DEMO_NEEDS_GB ? `; the first ./scripts/demo needs about ${DEMO_NEEDS_GB} GB` : ''}`, 'free some space on this disk');
  note('Environment', 'Development · synthetic data · Simulated POS only');
  say(bad === 0 ? '\nEverything needed is in place.' : `\n${bad} problem${bad === 1 ? '' : 's'} to fix.`);
  process.exit(bad === 0 ? 0 : 1);
}

function printAccounts() {
  say(`
RELAY is running — Development · synthetic data · Simulated POS

  API            http://127.0.0.1:${API_PORT}/api/v1
  Simulated POS  http://127.0.0.1:${SIM_PORT}  (separate synthetic provider)

Ready restaurant: Harbor Street Grill · Main kitchen
  Owner     owner@harbor.example.test       (signs in with email + password)
  Manager   manager@harbor.example.test
  Kitchen   Gary Grill 4827 · Ana Assembly 5913 · Fay Fryer 3608   (PIN on a paired device)
  Expediter Eli Expediter 7306
  Fixture password for every seeded sign-in: relay-demo-2026
Second, unrelated business: Cedar Table Café — owner@cedar.example.test

These sign-ins exist only in this disposable local database.

Next:
  ./scripts/demo                   build the app and open it on two simulators (needs a Mac)
  ./scripts/demo-order             send the two-burger ticket from the Simulated POS
  ./scripts/dev-down               stop everything
`);
}

try {
  if (cmd === 'doctor') await doctor();
  else if (cmd === 'up') {
    await up({ seed: !has('--no-seed') });
    printAccounts();
  } else if (cmd === 'down') {
    await down({ keepDatabase: has('--keep-database') });
  } else if (cmd === 'status') {
    for (const [k, v] of Object.entries(await status())) say(`${k.padEnd(9)} ${v}`);
  } else if (cmd === 'demo') {
    await up({ seed: true });
    printAccounts();
    if (process.platform !== 'darwin' || !which('xcodebuild')) throw new Error('RELAY is running, but the app was not opened: that needs a Mac with Xcode.');
    if (has('--xcode')) {
      say('Opening the Xcode project…');
      spawnSync('open', [join(ROOT, 'ios', 'Relay.xcodeproj')], { stdio: 'inherit' });
    } else runDemo({ show: !has('--no-open') });
  } else if (cmd === 'demo-order') {
    const st = await status();
    if (!String(st.api).startsWith('healthy')) throw new Error('The stack is not running. Start it with ./scripts/dev-up.');
    const step = args[0] ?? 'held';
    if (step === 'held') {
      say('Sending ticket 0042: two burgers, held at the POS (no kitchen work yet)…');
      process.exit(runNode(['scripts/sim.ts', 'ticket', 'burger:2', '--hold', '--table', '12', '--ticket', '0042']).status ?? 1);
    } else if (step === 'release') {
      if (!args[1]) throw new Error('usage: ./scripts/demo-order release <order>   (the ord_… id printed when the ticket was sent)');
      process.exit(runNode(['scripts/sim.ts', 'fire-all', args[1]]).status ?? 1);
    } else {
      process.exit(runNode(['scripts/sim.ts', ...args]).status ?? 1);
    }
  } else if (cmd === 'reset') {
    // Guarded reset of the disposable synthetic development database. Nothing else is touched.
    if (!has('--yes-delete-synthetic-dev-data')) {
      say('This deletes ONLY the local synthetic development databases (relay_dev, relay_control_dev) in the project-owned PostgreSQL under .local/.\nRe-run with: ./scripts/reset-dev --yes-delete-synthetic-dev-data');
      process.exit(2);
    }
    await down({ keepDatabase: true });
    process.env.RELAY_ALLOW_DEV_RESET = 'yes';
    dropDatabase('relay_dev');
    dropDatabase('relay_control_dev');
    say('Synthetic development data deleted. Run ./scripts/dev-up to start fresh.');
  } else if (cmd === 'verify') {
    // Tests create and drop their own databases (relay_test_*) in the project-owned PostgreSQL.
    ensureDependencies();
    ensurePostgresBinaries();
    ensureCluster();
    const steps = [
      ['Type check', 'npx', ['tsc', '--noEmit', '-p', 'tsconfig.json']],
      ['Lint and format', 'npx', ['biome', 'check', 'src', 'test', 'scripts']],
      ['Backend tests', process.execPath, ['--test', '--test-concurrency=1', ...(has('--quick') ? ['test/domain/acceptance-a.test.ts'] : ['test/**/*.test.ts'])]],
    ];
    let failed = 0;
    for (const [label, bin, a] of steps) {
      say(`\n== ${label}`);
      const r = spawnSync(bin, a, { cwd: BACKEND, stdio: 'inherit', env: { ...process.env, RELAY_ENV: 'test' } });
      say(`== ${label}: ${r.status === 0 ? 'passed' : `FAILED (exit ${r.status})`}`);
      if (r.status !== 0) failed++;
    }
    if (has('--backend-only')) say('\n== iOS: left out, as asked');
    else if (process.platform === 'darwin' && which('xcodebuild')) {
      const what = has('--no-ui') ? 'iOS unit tests' : 'iOS unit tests, and the UI tests on two simulators';
      say(`\n== ${what}`);
      const r = spawnSync(join(ROOT, 'scripts', 'ios-test'), [has('--no-ui') ? 'unit' : 'all'], { cwd: ROOT, stdio: 'inherit' });
      say(`== ${what}: ${r.status === 0 ? 'passed' : `FAILED (exit ${r.status})`}`);
      if (r.status !== 0) failed++;
    } else {
      // A check that cannot run has not passed.
      say('\n== iOS: NOT RUN, it needs a Mac with Xcode. Use --backend-only to leave it out.');
      failed++;
    }
    process.exit(failed === 0 ? 0 : 1);
  } else {
    say('usage: cli.mjs doctor|up|down|status|demo|demo-order|reset|verify');
    process.exit(2);
  }
} catch (e) {
  console.error(`\n${e.message ?? e}`);
  process.exit(1);
}

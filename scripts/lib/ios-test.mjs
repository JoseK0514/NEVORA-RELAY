#!/usr/bin/env node
// Runs the iOS tests on simulators against the real local stack.
//
//   ios-test unit         unit and contract tests on one iPhone simulator
//   ios-test ui           two-simulator acceptance, onboarding, reconnect, owner tour and accessibility tests
//   ios-test all          both (default)
//
// Options: --keep-stack (leave the local stack running afterwards).
//          --group=<name> (only one group of the UI tests: acceptance, phone, kitchen, owner, accessibility or account). Use recovery for the U11 pair or forms for the owner input and orientation checks.
//            The groups do not depend on each other, so CI runs them at the same time on separate
//            machines, each with its own stack and simulators. Without it every group runs in turn.
// Each test's result bundle includes Xcode's own screen recording, exported with the screenshots.
//
// The UI tests coordinate two simulators through a small conductor that only exists for tests:
// it relays named signals between the two test runs, can stop and start the API process so
// reconnect behaviour is tested against a real outage, and can make a paired device's PIN session
// look unused for longer than the server allows, so no test waits 15 minutes. It also makes chosen
// requests of the app fail (fault-proxy.mjs) and puts the second synthetic restaurant into recovery,
// the way a restore from a backup does.
//
// The UI tests run on their own disposable database (relay_test_uitests), recreated at the start, so
// development data is never read or changed. A running development stack is stopped first and
// is not restarted afterwards.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { startFaultProxy } from './fault-proxy.mjs';
import { ageSessions, beginTestRecovery, dropDatabase, ensureCluster, ROOT } from './pg.mjs';
import { API_PORT, down, ensureDependencies, ensurePostgresBinaries, farDayCutoff, say, startService, stopService, up } from './stack.mjs';

const IOS = join(ROOT, 'ios');
const DERIVED = join(IOS, 'build', 'DerivedData');
const args = process.argv.slice(2);
const mode = args.find((a) => !a.startsWith('--')) ?? 'all';
const has = (flag) => args.includes(flag);
const GROUPS = { forms: ['phone', 'pad'], recovery: ['phone', 'pad'], acceptance: ['phone', 'pad'], phone: ['phone'], kitchen: ['phone'], owner: ['phone', 'pad'], 'owner-ipad': ['pad'], 'owner-iphone': ['phone'], accessibility: ['phone', 'pad'], account: ['phone'], 'account-in': ['phone'], 'account-care': ['phone'], 'account-looks': ['phone'], changes: ['phone', 'pad'] };
const group = args.find((a) => a.startsWith('--group='))?.slice('--group='.length) ?? null;
if (group && !GROUPS[group]) throw new Error(`Unknown group "${group}". Use one of: ${Object.keys(GROUPS).join(', ')}.`);
// Two groups have parts that CI runs side by side; "owner" and "account" are all of theirs, one after the other.
const inGroup = (name) => !group || group === name || (['owner', 'account'].includes(group) && name.startsWith(`${group}-`));
const uses = (kind) => !group || GROUPS[group].includes(kind);
const CONDUCTOR_PORT = Number(process.env.RELAY_CONDUCTOR_PORT ?? 4399);
const PROXY_PORT = Number(process.env.RELAY_TEST_PROXY_PORT ?? 4398);

function sh(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0 && !opts.allowFailure) throw new Error(`${cmd} ${argv.join(' ')} failed:\n${r.stderr || r.stdout}`);
  return r.stdout ?? '';
}

/** Picks the newest-runtime simulator whose name matches one of the preferences, in order. */
function pickSimulator(kind, preferences) {
  const all = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])).devices;
  // RELAY's own simulator, made by ./scripts/demo, before any that belongs to other work.
  for (const [runtime, devices] of Object.entries(all)) {
    const own = devices.find((d) => d.name === `RELAY ${kind}`);
    if (own) return { ...own, runtime };
  }
  const runtimes = Object.keys(all)
    .filter((k) => k.includes('iOS'))
    .sort()
    .reverse();
  for (const runtime of runtimes) {
    const devices = all[runtime].filter((d) => d.name.startsWith(kind));
    for (const wanted of preferences) {
      const hit = devices.find((d) => d.name === wanted);
      if (hit) return { ...hit, runtime };
    }
    if (devices.length > 0) return { ...devices[0], runtime };
  }
  throw new Error(`No available ${kind} simulator found. Install an iOS simulator runtime in Xcode.`);
}

/** The smallest iPhone that iOS still runs on, made for this run. Null where Xcode does not know it. */
function smallPhone() {
  const type = 'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation';
  const udid = sh('xcrun', ['simctl', 'create', 'RELAY small', type], { allowFailure: true }).trim();
  if (!/^[0-9A-F-]{36}$/.test(udid)) {
    say('No small iPhone simulator can be made here; its screens are not checked in this run.');
    return null;
  }
  return { udid, name: 'iPhone SE (3rd generation)', state: 'Shutdown', runtime: '' };
}

/** Starts booting a simulator without waiting, so several can boot while the app builds. */
function startBoot(sim) {
  spawn('xcrun', ['simctl', 'boot', sim.udid], { stdio: 'ignore' }).on('error', () => {});
}

function boot(sim) {
  sh('xcrun', ['simctl', 'boot', sim.udid], { allowFailure: true });
  sh('xcrun', ['simctl', 'bootstatus', sim.udid, '-b']);
  say(`Simulator ready: ${sim.name}`);
}

// Simulator builds are signed ad hoc ("sign to run locally"). An unsigned app has no keychain,
// so a sign-in or pairing would not survive the app being reopened.
const SIGNING = ['CODE_SIGN_IDENTITY=-', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGNING_ALLOWED=YES'];
const UI_DATABASE = 'relay_test_uitests';
// Reported, not failed: a busy CI machine alone can take longer. A real device is where it counts.
const SLOW_UNLOCK_SECONDS = 5;
const TEST_TIMEOUT_MINUTES = Number(process.env.RELAY_UI_TEST_TIMEOUT_MINUTES ?? 30);

function xctestrun() {
  const products = join(DERIVED, 'Build', 'Products');
  const file = readdirSync(products).find((f) => f.endsWith('.xctestrun'));
  if (!file) throw new Error('No .xctestrun file found. The build step did not produce test products.');
  return join(products, file);
}

function build() {
  say('== Building the app and tests for the simulator');
  const r = spawnSync(
    'xcodebuild',
    ['build-for-testing', '-project', 'Relay.xcodeproj', '-scheme', 'Relay', '-configuration', 'Debug', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', DERIVED, ...SIGNING, '-quiet'],
    { cwd: IOS, stdio: 'inherit' },
  );
  if (r.status !== 0) throw new Error('The iOS build failed.');
}

// "Signal kill before establishing connection" is macOS ending the test program before any test began,
// as it does when memory runs out. A test program that keeps being killed still fails after the retries.
const INFRASTRUCTURE_FAILURE = /Unable to find a device matching|Timed out while enabling automation mode|hung before establishing connection|failed to initialize for UI testing|crashed with signal kill before establishing connection|Failed to background test runner/;
// XCTest reports these as test errors, but they say the test runner lost the app or the
// simulator, not that the app did something wrong. Checks that fail after one of them are
// consequences of it; checks that failed before it still count as failed checks. "Lost connection
// to the application" is left out on purpose: the app crashing says the same, so it is a failure.
const AUTOMATION_LOST = /Failed to get list of active applications|Timed out while fetching attributes|Timed out while evaluating UI query/;
// One device of a pair giving up on the other, which says nothing about the one that waited.
const WAITED_FOR_OTHER = /Timed out waiting for the other device/;

/** Runs selected tests on one simulator once. Resolves with the exit code; never rejects. */
function runOnce(label, sim, only, out, env = {}) {
  const bundle = join(out, `${label}.xcresult`);
  rmSync(bundle, { recursive: true, force: true });
  const argv = ['test-without-building', '-xctestrun', xctestrun(), '-destination', `platform=iOS Simulator,id=${sim.udid}`, '-resultBundlePath', bundle, '-parallel-testing-enabled', 'NO'];
  for (const t of only) argv.push(`-only-testing:${t}`);
  const log = join(out, `${label}.log`);
  return new Promise((resolve) => {
    const child = spawn('xcodebuild', argv, { cwd: IOS, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(log, '');
    let assertionFailed = false;
    let infrastructure = false;
    let automationLost = false;
    let slowestUnlock = null;
    // The log is written as it arrives, so an interrupted or cancelled run still leaves evidence.
    const keep = (chunk) => {
      appendFileSync(log, chunk);
      for (const line of String(chunk).split('\n')) {
        if (/: error: -\[/.test(line)) {
          if (AUTOMATION_LOST.test(line)) automationLost = true;
          else if (!automationLost && !WAITED_FOR_OTHER.test(line)) assertionFailed = true;
        }
        const unlock = /Checkpoint Unlock as .*: ([\d.]+) s/.exec(line);
        if (unlock) slowestUnlock = Math.max(slowestUnlock ?? 0, Number(unlock[1]));
        if (INFRASTRUCTURE_FAILURE.test(line) || AUTOMATION_LOST.test(line)) infrastructure = true;
        if (/Test Case .* (started|passed|failed)|Testing started|error:|\*\* TEST|XCTAssert|Checkpoint|Accessibility audit|^\S+: .* \(.*“/.test(line)) say(`[${label}] ${line.trim().slice(0, 500)}`);
      }
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const limit = setTimeout(() => {
      say(`== ${label}: no result after ${TEST_TIMEOUT_MINUTES} minutes; stopping it`);
      child.kill('SIGINT');
    }, TEST_TIMEOUT_MINUTES * 60_000);
    child.on('close', (code) => {
      clearTimeout(limit);
      // Only a run with no failed check of its own counts as a simulator or runner problem.
      resolve({ label, code, bundle, slowestUnlock, checkFailed: assertionFailed, infrastructure: code !== 0 && infrastructure && !assertionFailed });
    });
  });
}

/**
 * Runs selected tests on one simulator. A run that failed because the simulator or the test
 * runner did not start (never because an assertion failed) is tried again, after `beforeRetry`.
 */
async function runTests(label, sim, only, out, env = {}, { retries = 2, beforeRetry = async () => {}, retryAnyFailure = false } = {}) {
  let result;
  let runs = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      say(
        retryAnyFailure
          ? `== ${label}: did not pass; trying again (${attempt} of ${retries})`
          : `== ${label}: the simulator or test runner did not start or stopped responding; trying again (${attempt} of ${retries})`,
      );
      if (existsSync(join(out, `${label}.log`))) renameSync(join(out, `${label}.log`), join(out, `${label}.attempt-${attempt}.log`));
      await beforeRetry();
    }
    result = await runOnce(label, sim, only, out, env);
    runs += 1;
    if (result.code === 0 || !(result.infrastructure || retryAnyFailure)) break;
  }
  say(`== ${label}: ${result.code === 0 ? 'passed' : `FAILED (exit ${result.code})`}${runs > 1 ? ` after ${runs} runs` : ''}`);
  return { ...result, runs };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A simulator that has just started keeps the machine busy for minutes (it builds caches and
 * indexes its disk), and on a small CI machine the first tests then time out for no fault of the
 * app. This waits until the machine's load has come down, or a limit passes, and says what it saw.
 */
async function settle(limitMinutes = 12) {
  const cores = cpus().length;
  const calm = cores * 1.25;
  const deadline = Date.now() + limitMinutes * 60_000;
  say(`== Waiting for the machine to settle after starting the simulators (${cores} cores; waiting for a one-minute load under ${calm.toFixed(1)})`);
  for (;;) {
    const load = loadavg()[0];
    if (load <= calm) {
      say(`Load ${load.toFixed(1)}: settled.`);
      return;
    }
    if (Date.now() >= deadline) {
      say(`Load ${load.toFixed(1)} after ${limitMinutes} minutes: going on anyway.`);
      return;
    }
    say(`Load ${load.toFixed(1)}: waiting.`);
    await pause(30_000);
  }
}

/**
 * Notes every 10 seconds how busy the machine is, so a slow step in a test can be told apart from a
 * slow machine. Returns a function that stops it.
 */
function watchMachine(file) {
  const script = "vm_stat | grep -E 'free|compressor|swapouts' | tr -s ' ' | tr '\\n' ' '; sysctl -n vm.swapusage; ps -Aceo pcpu,comm -r | sed -n '2,9p' | tr -s ' ' | tr '\\n' ';'";
  // Read without waiting for it: the test devices signal each other through this same process.
  const note = () =>
    execFile('/bin/sh', ['-c', script], { timeout: 8_000 }, (_, text) => {
      const load = loadavg().map((n) => n.toFixed(1)).join(' ');
      appendFileSync(file, `${new Date().toISOString()} load ${load} | ${String(text ?? '').replaceAll('\n', ' | ').trim()}\n`);
    });
  const timer = setInterval(note, 10_000);
  return () => clearInterval(timer);
}

/** Keeps what the app itself wrote to the simulator's log during the last `minutes`. */
function keepAppLog(sim, minutes, file) {
  const predicate = 'subsystem == "com.nevora.relay" OR (process == "Relay" AND subsystem == "com.apple.CFNetwork")';
  writeFileSync(file, sh('xcrun', ['simctl', 'spawn', sim.udid, 'log', 'show', '--style', 'compact', '--last', `${minutes}m`, '--predicate', predicate], { allowFailure: true, timeout: 180_000 }));
}

function startConductor(proxy) {
  const signals = new Map();
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://conductor');
      const [, area, name] = url.pathname.split('/');
      if (area === 'health') return send(200, { ok: true });
      if (area === 'signal' && name) {
        if (req.method === 'POST') {
          signals.set(name, url.searchParams.get('value') ?? '1');
          say(`[conductor] signal ${name}`);
          return send(200, { set: true });
        }
        return send(200, { set: signals.has(name), value: signals.get(name) ?? null });
      }
      if (area === 'api' && req.method === 'POST' && name === 'stop') {
        await stopService('api');
        say('[conductor] API stopped');
        return send(200, { stopped: true });
      }
      if (area === 'api' && req.method === 'POST' && name === 'start') {
        await startService('api');
        say('[conductor] API started');
        return send(200, { started: true });
      }
      if (area === 'intake' && req.method === 'POST') {
        // The local harness owns this stack. No fault endpoint is compiled into either product.
        if (name === 'pause') {
          await stopService('worker');
          // Finish any startup reconciliation before the test sends the missing ticket.
        } else if (name === 'resume') {
          await startService('worker');
          return send(200, { resumed: true });
        } else if (name !== 'fail') return send(404, { error: 'unknown' });
        const { loadConfig } = await import('../../backend/src/config.ts');
        const { buildRuntime } = await import('../../backend/src/compose.ts');
        const { drainJobs } = await import('../../backend/src/app/integration.ts');
        const config = loadConfig({ RELAY_ENV: 'test', RELAY_DB_NAME: UI_DATABASE, RELAY_CONTROL_DB_NAME: `${UI_DATABASE}_ctl` });
        const runtime = buildRuntime(config, { faultHook(point) {
          if (name === 'fail' && point === 'worker-before-apply') throw new Error('Synthetic intake interrupted');
        } });
        try {
          const attempts = await drainJobs(runtime.integration, { backoffSeconds: 0 });
          if (name === 'fail' && !attempts) throw new Error('No intake job to interrupt');
          return send(200, { attempts });
        } finally {
          await runtime.close();
        }
      }
      if (area === 'sessions' && req.method === 'POST' && name === 'quiet') {
        const device = url.searchParams.get('device') ?? '';
        const aged = ageSessions(UI_DATABASE, device);
        say(`[conductor] ${device}: ${aged} PIN session(s) left alone`);
        return aged > 0 ? send(200, { aged }) : send(404, { error: `No open PIN session on a device named "${device}"` });
      }
      if (area === 'fault' && req.method === 'POST' && name === 'set') {
        const [match, how] = [url.searchParams.get('match') ?? '', url.searchParams.get('how') ?? ''];
        if (!match) return send(400, { error: 'Say which requests fail' });
        proxy.fail(match, how);
        say(`[conductor] from now on ${how}: ${match}`);
        return send(200, { set: true });
      }
      if (area === 'fault' && req.method === 'POST' && name === 'clear') {
        proxy.clear();
        say('[conductor] every request passes again');
        return send(200, { cleared: true });
      }
      if (area === 'recovery' && req.method === 'POST' && name === 'begin') {
        const report = await beginTestRecovery(UI_DATABASE, `${UI_DATABASE}_ctl`, url.searchParams.get('location') ?? '');
        say(`[conductor] recovery begun: ${report.quarantinedBalances} balance(s) to confirm`);
        return send(200, { balances: report.quarantinedBalances });
      }
      send(404, { error: 'unknown' });
    } catch (e) {
      send(500, { error: String(e?.message ?? e) });
    }
  });
  return new Promise((resolve) => server.listen(CONDUCTOR_PORT, '127.0.0.1', () => resolve(server)));
}

function exportAttachments(bundle, dir) {
  if (!existsSync(bundle)) return;
  mkdirSync(dir, { recursive: true });
  sh('xcrun', ['xcresulttool', 'export', 'attachments', '--path', bundle, '--output-path', dir], { allowFailure: true });
}

async function main() {
  if (process.platform !== 'darwin') {
    say('iOS tests need macOS with Xcode. On this machine they are skipped; CI runs them on GitHub macOS runners.');
    process.exit(0);
  }
  const out = join(IOS, 'build', 'evidence');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const phone = pickSimulator('iPhone', ['iPhone 17', 'iPhone 17 Pro', 'iPhone 16', 'iPhone 16 Pro']);
  say(`iPhone simulator: ${phone.name} (${phone.runtime.split('.').pop()})`);

  const pad =
    mode === 'ui' || mode === 'all'
      ? pickSimulator('iPad', ['iPad Pro 11-inch (M5)', 'iPad Pro 11-inch (M4)', 'iPad Air 11-inch (M3)', 'iPad Air 11-inch (M2)', 'iPad (A16)'])
      : null;
  // A first boot takes minutes on a fresh machine; let the simulators boot while the app builds.
  // Only acceptance needs both simulators at once. The other groups open one at a time: a second
  // one that is only waiting its turn makes a small CI machine several times busier.
  const together = !group || group === 'acceptance' || group === 'recovery';
  const first = (group === 'owner' || group === 'owner-ipad') && pad ? pad : phone;
  if (together) {
    startBoot(phone);
    if (pad) startBoot(pad);
  } else {
    startBoot(first);
  }

  if (!existsSync(join(DERIVED, 'Build', 'Products')) || !has('--skip-build')) build();
  const results = [];

  if (mode === 'unit' || mode === 'all') {
    boot(phone);
    results.push(await runTests('unit', phone, ['RelayTests'], out));
  }

  if (mode === 'ui' || mode === 'all') {
    say(`iPad simulator: ${pad.name} (${pad.runtime.split('.').pop()})`);
    // The UI tests run on their own disposable database, never on development data.
    const freshStack = async () => {
      await down({ keepDatabase: true });
      dropDatabase(UI_DATABASE);
      dropDatabase(`${UI_DATABASE}_ctl`);
      process.env.RELAY_SEED_DAY_CUTOFF = farDayCutoff();
      await up({ seed: true, database: UI_DATABASE, controlDatabase: `${UI_DATABASE}_ctl` });
    };
    say('== Starting the local stack on a fresh synthetic test database');
    ensureDependencies();
    ensurePostgresBinaries();
    ensureCluster();
    await freshStack();
    const proxy = await startFaultProxy({ port: PROXY_PORT, apiPort: API_PORT, log: (what) => say(`[proxy] ${what}`) });
    let conductor = await startConductor(proxy);
    const env = {
      TEST_RUNNER_RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`,
      TEST_RUNNER_RELAY_CONDUCTOR_URL: `http://127.0.0.1:${CONDUCTOR_PORT}`,
      TEST_RUNNER_RELAY_PROXY_URL: `http://127.0.0.1:${PROXY_PORT}`,
    };
    if (together) {
      boot(phone);
      boot(pad);
    } else {
      boot(first);
    }
    // Asking xcodebuild for destinations once warms up device discovery, which can exceed its own
    // one-minute limit on a freshly started machine.
    sh('xcodebuild', ['-showdestinations', '-project', 'Relay.xcodeproj', '-scheme', 'Relay'], { cwd: IOS, allowFailure: true, timeout: 240_000 });
    const stopWatching = watchMachine(join(out, 'machine.log'));
    const testsBegan = Date.now();
    const labelOf = (sim) => (sim === phone ? 'iphone' : sim === pad ? 'ipad' : 'small-iphone');
    const logKept = new Set();
    const keepLogOf = (sim) => {
      if (logKept.has(sim)) return;
      logKept.add(sim);
      keepAppLog(sim, Math.ceil((Date.now() - testsBegan) / 60_000), join(out, `app-${labelOf(sim)}.log`));
    };
    // The warm-up checks nothing about the product beyond "the app starts and reaches the
    // server"; its job is to take the slow first launch. So it is run again after any failure,
    // and the summary says how many runs it took.
    const warmUp = async (sim) => results.push(await runTests(`warm-up-${labelOf(sim)}`, sim, ['RelayUITests/WarmUpTests'], out, env, { retryAnyFailure: true }));
    /** Moves on from one simulator to the other, when only one is open at a time. */
    const changeTo = async (next, previous) => {
      if (together) return;
      keepLogOf(previous);
      // A simulator that was already open before this run is somebody's own; leave it open.
      if (previous.state === 'Shutdown') sh('xcrun', ['simctl', 'shutdown', previous.udid], { allowFailure: true });
      boot(next);
      await settle(8);
      await warmUp(next);
    };
    const appearance = (sim, mode) => sh('xcrun', ['simctl', 'ui', sim.udid, 'appearance', mode], { allowFailure: true });
    try {
      // The first launch on a simulator that has just started can take minutes. Doing it once
      // per simulator, one at a time, keeps that out of the scenario where both run together.
      await settle();
      say('== Warm-up: first launch on each simulator');
      for (const sim of together ? [phone, pad] : [first]) await warmUp(sim);

      if (group === 'forms') {
        say('== Invitation, PIN labels, Spanish pairing and station targets (iPhone, then iPad)');
        results.push(await runTests('forms-iphone', phone, ['RelayUITests/OwnerFormTests'], out, env));
        await changeTo(pad, phone);
        results.push(await runTests('forms-ipad', pad, ['RelayUITests/OwnerFormTests'], out, env));
      }
      if (inGroup('acceptance')) {
        say('== Acceptance A on two simulators at once (iPhone = line device, iPad = pass device)');
        // The two devices depend on each other, so they are retried together, from fresh data.
        let pair;
        let pairRuns = 0;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) {
            say(`== Acceptance A: a simulator or test runner did not start or stopped responding; starting both again from fresh data (${attempt} of 2)`);
            for (const { label } of pair) if (existsSync(join(out, `${label}.log`))) renameSync(join(out, `${label}.log`), join(out, `${label}.attempt-${attempt}.log`));
            conductor.close();
            await freshStack();
            conductor = await startConductor(proxy);
          }
          pair = await Promise.all([
            runTests('acceptance-line-iphone', phone, ['RelayUITests/AcceptanceLineDeviceTests'], out, env, { retries: 0 }),
            runTests('acceptance-pass-ipad', pad, ['RelayUITests/AcceptancePassDeviceTests'], out, env, { retries: 0 }),
          ]);
          pairRuns += 1;
          // A failed check on either device is a verdict, whatever happened to the other one.
          if (pair.some((r) => r.checkFailed) || !pair.some((r) => r.infrastructure)) break;
        }
        results.push(...pair.map((r) => ({ ...r, runs: pairRuns })));
      }
      if (inGroup('acceptance') || group === 'recovery') {
        say('== U11: manager retries a missing ticket on iPhone while iPad watches the grill');
        if (group !== 'recovery') await freshStack();
        results.push(...await Promise.all([
          runTests('missing-ticket-manager', phone, ['RelayUITests/MissingTicketManagerTests'], out, env, { retries: 0 }),
          runTests('missing-ticket-kitchen', pad, ['RelayUITests/MissingTicketKitchenTests'], out, env, { retries: 0 }),
        ]));
      }

      // One simulator at a time from here: a small CI machine cannot start two UI test runners reliably.
      // The tests of the day are in two groups, each well inside the time for one run.
      const daily = (names) => names.map((name) => `RelayUITests/DailyWorkUITests/${name}`);
      if (inGroup('phone')) {
        say('== Onboarding from a clean install (iPhone)');
        results.push(await runTests('onboarding-iphone', phone, ['RelayUITests/OnboardingTests'], out, env));
        say('== The demo restaurant (iPhone)');
        results.push(await runTests('demo-restaurant-iphone', phone, ['RelayUITests/DemoRestaurantTests'], out, env));
        say('== An owner who forgot the password (iPhone)');
        results.push(await runTests('recovery-code-iphone', phone, ['RelayUITests/RecoveryCodeTests'], out, env));
        say('== The work of a day when something does not go as planned (iPhone)');
        results.push(await runTests('daily-work-owner-iphone', phone, daily(['testAPageOpensCompleteAndNothingMoves', 'testADayWithItsTimesAndWhatAFingerHits', 'testAListThatCouldNotBeReadNeverLosesARecipe', 'testACountAfterARestoreSaysWhatItDoes']), out, env));
      }
      // In a full run the iPhone's part is with the kitchen and the iPad's with the owner.
      if (inGroup('kitchen') || group === 'changes') {
        say('== An order that changes while it is cooking, and after it left (iPhone, English and Spanish)');
        results.push(await runTests('changed-order-iphone', phone, ['RelayUITests/ChangedOrderTests'], out, env));
      }
      if (group === 'changes') await changeTo(pad, phone);
      if (inGroup('owner-ipad') || group === 'changes') {
        say('== An order that changes while it is cooking, and after it left (iPad)');
        results.push(await runTests('changed-order-ipad', pad, ['RelayUITests/ChangedOrderTests'], out, env));
      }
      if (inGroup('kitchen')) {
        say('== Station screen in Spanish and a cook reporting a mistake (iPhone)');
        results.push(await runTests('kitchen-spanish-iphone', phone, ['RelayUITests/KitchenSpanishTests'], out, env));
        say('== A cook takes back a Start tapped by mistake (iPhone)');
        results.push(await runTests('undo-start-iphone', phone, ['RelayUITests/UndoStartTests'], out, env));
        say('== A station screen left alone (iPhone)');
        results.push(await runTests('left-alone-iphone', phone, ['RelayUITests/LeftAloneTests'], out, env));
        say('== A station on a bad connection (iPhone)');
        // Last: it fills the board.
        results.push(await runTests('daily-work-station-iphone', phone, daily(['testAStationOnABadConnection']), out, env));
      }
      const account = (names) => names.map((name) => `RelayUITests/AccountTests/${name}`);
      if (inGroup('account-in')) {
        say('== Signing in and codes by email (iPhone)');
        results.push(await runTests('sign-in-iphone', phone, ['RelayUITests/SignInTransitionTests'], out, env));
        const waysIn = [
          'testACodeByEmailSignsInAndStaysSignedIn',
          'testAForgottenPasswordIsReplacedByEmail',
          'testAnAccountWithoutAPasswordGetsOneLater',
          'testAnInvitationKeepsWhatWasTypedWhenThePinIsMissing',
          'testAPinSaysWhatIsMissing',
        ];
        results.push(await runTests('account-iphone', phone, account(waysIn), out, env));
      }
      if (inGroup('account-care')) {
        say('== My account and deleting it (iPhone)');
        const lookingAfter = [
          'testARestaurantIsHandedOverWithAnEmailedCode',
          'testChangingThePasswordEndsTheOtherSignIns',
          'testDeletingAnAccountClosesTheRestaurant',
          'testLookingAfterTheAccount',
          'testThePrivacyPolicyTheTermsAndSupport',
        ];
        results.push(await runTests('account-care-iphone', phone, account(lookingAfter), out, env));
        say('== Face ID before Relay opens, and a shared kitchen device (iPhone)');
        results.push(await runTests('app-lock-iphone', phone, ['RelayUITests/AppLockTests'], out, env));
        results.push(await runTests('shared-device-iphone', phone, ['RelayUITests/SharedDeviceTests'], out, env));
      }
      if (inGroup('account-looks')) {
        say('== The account screens in Spanish, dark, and at the largest text size (iPhone, then a small one)');
        // Dark is a setting of the simulator: asked for by the test alone, it did not reach the app.
        const looks = async (sim, label) => {
          const test = (name) => `RelayUITests/AccountLooksTests/${name}`;
          results.push(await runTests(`account-looks-${label}`, sim, [test('testPlain'), test('testSpanish')], out, env));
          appearance(sim, 'dark');
          results.push(await runTests(`account-large-${label}`, sim, [test('testDarkWithTheLargestText')], out, env));
          appearance(sim, 'light');
        };
        await looks(phone, 'iphone');
        const small = smallPhone();
        if (small) {
          await changeTo(small, phone);
          await looks(small, 'small-iphone');
          // Made for this run only.
          sh('xcrun', ['simctl', 'delete', small.udid], { allowFailure: true });
        }
      }
      if (inGroup('owner-ipad')) {
        say('== Reconnect, changed order and revocation (iPad)');
        results.push(await runTests('reconnect-ipad', pad, ['RelayUITests/ReconnectTests'], out, env));
        say('== Owner tour (iPad)');
        // An open replacement from the change tests can turn late during an unrelated
        // assertion. Give each tour its own orders, stock and service clock.
        await freshStack();
        results.push(await runTests('owner-tour-ipad', pad, ['RelayUITests/OwnerTourTests'], out, env));
      }
      if (group === 'owner') await changeTo(phone, pad);
      if (inGroup('owner-iphone')) {
        say('== Owner tour (iPhone)');
        await freshStack();
        results.push(await runTests('owner-tour-iphone', phone, ['RelayUITests/OwnerTourTests'], out, env));
        say('== Every owner screen in Spanish (iPhone)');
        results.push(await runTests('owner-spanish-iphone', phone, ['RelayUITests/OwnerSpanishTests'], out, env));
      }
      if (inGroup('accessibility')) {
        say('== Larger text, dark appearance and the accessibility audit (iPhone, then iPad)');
        appearance(phone, 'dark');
        results.push(await runTests('accessibility-iphone', phone, ['RelayUITests/AccessibilityTests'], out, env));
        appearance(phone, 'light');
        await changeTo(pad, phone);
        appearance(pad, 'dark');
        results.push(await runTests('accessibility-ipad', pad, ['RelayUITests/AccessibilityTests'], out, env));
        appearance(pad, 'light');
      }
    } finally {
      stopWatching();
      if (uses('phone')) keepLogOf(phone);
      if (uses('pad')) keepLogOf(pad);
      conductor.close();
      proxy.close();
      if (!has('--keep-stack')) await down();
    }
  }

  for (const r of results) exportAttachments(r.bundle, join(out, 'attachments', r.label));
  writeFileSync(
    join(out, 'summary.json'),
    `${JSON.stringify({ ranAt: new Date().toISOString(), phone: phone.name, pad: pad?.name ?? null, results: results.map((r) => ({ test: r.label, exitCode: r.code, runs: r.runs ?? 1, slowestUnlockSeconds: r.slowestUnlock ?? undefined })) }, null, 2)}\n`,
  );
  say(`\nEvidence: ${out}`);
  for (const r of results) say(`  ${r.code === 0 ? 'passed' : 'FAILED'}  ${r.label}${(r.runs ?? 1) > 1 ? `  (${r.runs} runs: see the attempt logs)` : ''}${r.slowestUnlock > SLOW_UNLOCK_SECONDS ? `  (slow: an unlock took ${r.slowestUnlock} s)` : ''}`);
  process.exit(results.every((r) => r.code === 0) ? 0 : 1);
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});

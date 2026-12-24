#!/usr/bin/env node
// Runs the iOS tests on simulators against the real local stack.
//
//   ios-test unit         unit and contract tests on one iPhone simulator
//   ios-test ui           two-simulator acceptance, onboarding, owner tour and reconnect tests
//   ios-test all          both (default)
//
// Options: --keep-stack (leave the local stack running afterwards), --no-record (skip video).
//
// The UI tests coordinate two simulators through a small conductor that only exists for tests:
// it relays named signals between the two test runs and can stop and start the API process so
// reconnect behaviour is tested against a real outage.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ROOT } from './pg.mjs';
import { API_PORT, down, say, startService, stopService, up } from './stack.mjs';

const IOS = join(ROOT, 'ios');
const DERIVED = join(IOS, 'build', 'DerivedData');
const args = process.argv.slice(2);
const mode = args.find((a) => !a.startsWith('--')) ?? 'all';
const has = (flag) => args.includes(flag);
const CONDUCTOR_PORT = Number(process.env.RELAY_CONDUCTOR_PORT ?? 4399);

function sh(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0 && !opts.allowFailure) throw new Error(`${cmd} ${argv.join(' ')} failed:\n${r.stderr || r.stdout}`);
  return r.stdout ?? '';
}

/** Picks the newest-runtime simulator whose name matches one of the preferences, in order. */
function pickSimulator(kind, preferences) {
  const all = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])).devices;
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

function boot(sim) {
  sh('xcrun', ['simctl', 'boot', sim.udid], { allowFailure: true });
  sh('xcrun', ['simctl', 'bootstatus', sim.udid, '-b']);
}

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
    ['build-for-testing', '-project', 'Relay.xcodeproj', '-scheme', 'Relay', '-configuration', 'Debug', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', DERIVED, 'CODE_SIGNING_ALLOWED=NO', '-quiet'],
    { cwd: IOS, stdio: 'inherit' },
  );
  if (r.status !== 0) throw new Error('The iOS build failed.');
}

/** Runs selected tests on one simulator. Resolves with the exit code; never rejects. */
function runTests(label, sim, only, out, env = {}) {
  const bundle = join(out, `${label}.xcresult`);
  rmSync(bundle, { recursive: true, force: true });
  const argv = ['test-without-building', '-xctestrun', xctestrun(), '-destination', `platform=iOS Simulator,id=${sim.udid}`, '-resultBundlePath', bundle, '-parallel-testing-enabled', 'NO'];
  for (const t of only) argv.push(`-only-testing:${t}`);
  const log = join(out, `${label}.log`);
  return new Promise((resolve) => {
    const child = spawn('xcodebuild', argv, { cwd: IOS, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    const keep = (chunk) => {
      buffer += chunk;
      for (const line of String(chunk).split('\n')) {
        if (/Test Case .* (passed|failed)|error:|\*\* TEST|XCTAssert|Checkpoint/.test(line)) say(`[${label}] ${line.trim()}`);
      }
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('close', (code) => {
      writeFileSync(log, buffer);
      say(`== ${label}: ${code === 0 ? 'passed' : `FAILED (exit ${code})`}`);
      resolve({ label, code, bundle });
    });
  });
}

function startConductor() {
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
      send(404, { error: 'unknown' });
    } catch (e) {
      send(500, { error: String(e?.message ?? e) });
    }
  });
  return new Promise((resolve) => server.listen(CONDUCTOR_PORT, '127.0.0.1', () => resolve(server)));
}

function record(sim, file) {
  if (has('--no-record')) return null;
  const child = spawn('xcrun', ['simctl', 'io', sim.udid, 'recordVideo', '--codec', 'h264', '--force', file], { stdio: 'ignore' });
  return child;
}

async function stopRecording(child) {
  if (!child) return;
  child.kill('SIGINT');
  await new Promise((resolve) => {
    child.on('close', resolve);
    setTimeout(resolve, 15000);
  });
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

  if (!existsSync(join(DERIVED, 'Build', 'Products')) || !has('--skip-build')) build();
  const results = [];

  if (mode === 'unit' || mode === 'all') {
    boot(phone);
    results.push(await runTests('unit', phone, ['RelayTests'], out));
  }

  if (mode === 'ui' || mode === 'all') {
    const pad = pickSimulator('iPad', ['iPad Pro 11-inch (M5)', 'iPad Pro 11-inch (M4)', 'iPad Air 11-inch (M3)', 'iPad Air 11-inch (M2)', 'iPad (A16)']);
    say(`iPad simulator: ${pad.name} (${pad.runtime.split('.').pop()})`);
    say('== Starting the local stack with fresh synthetic data');
    await up({ seed: true });
    const conductor = await startConductor();
    const env = {
      TEST_RUNNER_RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`,
      TEST_RUNNER_RELAY_CONDUCTOR_URL: `http://127.0.0.1:${CONDUCTOR_PORT}`,
    };
    boot(phone);
    boot(pad);
    const phoneVideo = record(phone, join(out, 'acceptance-line-device-iphone.mp4'));
    const padVideo = record(pad, join(out, 'acceptance-pass-device-ipad.mp4'));
    try {
      say('== Acceptance A on two simulators at once (iPhone = line device, iPad = pass device)');
      const pair = await Promise.all([
        runTests('acceptance-line-iphone', phone, ['RelayUITests/AcceptanceLineDeviceTests'], out, env),
        runTests('acceptance-pass-ipad', pad, ['RelayUITests/AcceptancePassDeviceTests'], out, env),
      ]);
      results.push(...pair);
      await stopRecording(phoneVideo);
      await stopRecording(padVideo);

      say('== Onboarding (iPhone) and owner tour (iPad)');
      results.push(
        ...(await Promise.all([
          runTests('onboarding-iphone', phone, ['RelayUITests/OnboardingTests'], out, env),
          runTests('owner-tour-ipad', pad, ['RelayUITests/OwnerTourTests'], out, env),
        ])),
      );
      say('== Reconnect and revocation (iPad), owner tour (iPhone)');
      results.push(await runTests('reconnect-ipad', pad, ['RelayUITests/ReconnectTests'], out, env));
      results.push(await runTests('owner-tour-iphone', phone, ['RelayUITests/OwnerTourTests'], out, env));
    } finally {
      await stopRecording(phoneVideo);
      await stopRecording(padVideo);
      conductor.close();
      if (!has('--keep-stack')) await down();
    }
  }

  for (const r of results) exportAttachments(r.bundle, join(out, 'attachments', r.label));
  writeFileSync(
    join(out, 'summary.json'),
    `${JSON.stringify({ ranAt: new Date().toISOString(), phone: phone.name, results: results.map((r) => ({ test: r.label, exitCode: r.code })) }, null, 2)}\n`,
  );
  say(`\nEvidence: ${out}`);
  for (const r of results) say(`  ${r.code === 0 ? 'passed' : 'FAILED'}  ${r.label}`);
  process.exit(results.every((r) => r.code === 0) ? 0 : 1);
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});

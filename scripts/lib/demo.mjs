// Builds the app and opens it on two simulators of its own, against the running local stack.
// Simulators that already exist on this Mac are somebody's own: they are never used or changed.
import { spawnSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './pg.mjs';
import { say } from './stack.mjs';

const IOS = join(ROOT, 'ios');
const DERIVED = join(IOS, 'build', 'DerivedData');
const APP_ID = 'com.nevora.relay.dev';
/** What a first build and two new simulators take, with room to spare for the rest of the Mac. */
export const DEMO_NEEDS_GB = 5;
export const RELAY_SIMULATORS = [
  // The plain iPhone of the newest generation first, then a Pro, then whatever there is.
  { name: 'RELAY iPhone', family: 'iPhone', like: [/^iPhone \d+$/, /^iPhone \d+ Pro$/, /^iPhone/] },
  { name: 'RELAY iPad', family: 'iPad', like: [/^iPad Pro 11-inch/, /^iPad Air 11-inch/, /^iPad/] },
];

function sh(cmd, argv, { allowFailure = false, ...opts } = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error || (r.status !== 0 && !allowFailure)) throw new Error(`${cmd} ${argv.slice(0, 3).join(' ')} failed:\n${r.error?.message ?? (r.stderr || r.stdout || `exit ${r.status}`)}`);
  return r.stdout ?? '';
}

export function freeGigabytes(path = ROOT) {
  const disk = statfsSync(path);
  return (disk.bavail * disk.bsize) / 1e9;
}

const versionOf = (runtime) => (runtime.version ?? '0').split('.').map(Number);
const newestFirst = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

/**
 * The runtime and the model for a new simulator: the newest iOS that offers the best liked model.
 * A runtime made for one special device must not win over one that has an ordinary iPhone.
 */
export function chooseModel(runtimes, { family, like }) {
  const ours = runtimes.filter((r) => r.isAvailable && (r.platform === 'iOS' || r.name?.startsWith('iOS'))).sort(newestFirst);
  for (const wanted of like) {
    for (const runtime of ours) {
      const number = (t) => Number(t.name.match(/\d+/)?.[0] ?? 0);
      const type = (runtime.supportedDeviceTypes ?? []).filter((t) => t.productFamily === family && wanted.test(t.name)).sort((a, b) => number(b) - number(a))[0];
      if (type) return { runtime, type };
    }
  }
  return null;
}

/** What `simctl` knows, for `doctor` and for `demo`. */
export function simulators() {
  const devices = Object.values(JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])).devices).flat();
  const runtimes = JSON.parse(sh('xcrun', ['simctl', 'list', 'runtimes', '-j'])).runtimes;
  return RELAY_SIMULATORS.map((wanted) => ({ ...wanted, device: devices.find((d) => d.name === wanted.name) ?? null, choice: chooseModel(runtimes, wanted) }));
}

export function runDemo({ show = true } = {}) {
  const wanted = simulators();
  for (const { name, family, device, choice } of wanted) if (!device && !choice) throw new Error(`No iOS simulator runtime here offers an ${family} for "${name}". Install one in Xcode: Settings, Components.`);
  const free = freeGigabytes();
  if (wanted.some((w) => !w.device) && free < DEMO_NEEDS_GB) {
    throw new Error(`Only ${free.toFixed(1)} GB free on this disk. The first demo needs about ${DEMO_NEEDS_GB} GB for the build and two simulators. Free some space and run ./scripts/demo again; RELAY itself is running.`);
  }
  const ready = wanted.map(({ name, device, choice }) => {
    if (device) return { name, udid: device.udid };
    say(`Creating the simulator "${name}" (${choice.type.name}, ${choice.runtime.name})…`);
    return { name, udid: sh('xcrun', ['simctl', 'create', name, choice.type.identifier, choice.runtime.identifier]).trim() };
  });

  say('Building the app (a few minutes the first time)…');
  const build = spawnSync(
    'xcodebuild',
    // Signed ad hoc: an unsigned app has no keychain and would forget its sign-in.
    ['build', '-project', 'Relay.xcodeproj', '-scheme', 'Relay', '-configuration', 'Debug', '-destination', `platform=iOS Simulator,id=${ready[0].udid}`, '-derivedDataPath', DERIVED, 'CODE_SIGN_IDENTITY=-', 'CODE_SIGNING_REQUIRED=NO', 'CODE_SIGNING_ALLOWED=YES', '-quiet'],
    { cwd: IOS, stdio: 'inherit' },
  );
  if (build.status !== 0) throw new Error('The iOS build failed; see the errors above. RELAY itself is running.');
  const app = join(DERIVED, 'Build', 'Products', 'Debug-iphonesimulator', 'Relay.app');

  for (const { name, udid } of ready) {
    say(`Opening RELAY on "${name}"…`);
    sh('xcrun', ['simctl', 'boot', udid], { allowFailure: true });
    sh('xcrun', ['simctl', 'bootstatus', udid, '-b']);
    sh('xcrun', ['simctl', 'install', udid, app]);
    // Without this the app keeps showing its first version when it is already open.
    sh('xcrun', ['simctl', 'terminate', udid, APP_ID], { allowFailure: true });
    const started = sh('xcrun', ['simctl', 'launch', udid, APP_ID]).trim();
    if (!/: \d+$/.test(started)) throw new Error(`The app did not start on "${name}": ${started}`);
  }
  if (show) sh('open', ['-a', 'Simulator'], { allowFailure: true });
  say(`
RELAY is open on two simulators: RELAY iPad and RELAY iPhone.

First three things to do:
  1. RELAY iPad: sign in as the owner, with the email and password above.
  2. RELAY iPad: Setup, Devices, Pair a device. RELAY iPhone: Pair this device with a kitchen, and type the code.
  3. Send a ticket: ./scripts/demo-order

The rest is in docs/owner-walkthrough.md (five minutes).
`);
}

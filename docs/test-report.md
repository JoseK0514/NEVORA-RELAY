# Test report

What was run, where, and what came out. Each line names the command so it can be repeated.
Results that depend on a GitHub Actions run name the run; its logs and artifacts are the evidence.

Environments are kept apart on purpose:

| Environment | Status |
| --- | --- |
| Local stack with the Simulated POS and synthetic data | Tested (this report) |
| iOS simulators (iPhone 17 and iPad Pro 11-inch, iOS 26.5) on GitHub macOS runners | Tested (this report) |
| Physical iPhone or iPad | Not tested |
| A real POS provider | Not built; nothing was contacted |
| Hosted development environment | Not set up |
| Production | Not set up |

## Backend and database

Command, from the repository root:

```bash
./scripts/verify --backend-only
```

It runs the TypeScript type check, the linter and every backend test against a real
PostgreSQL database created for the run and dropped afterwards.

| Check | Result |
| --- | --- |
| Type check | Passed |
| Lint and format | Passed |
| Backend tests | 71 passed, 0 failed |

The 71 tests:

| File | Tests | What it proves |
| --- | --- | --- |
| `backend/test/domain/acceptance-a.test.ts` | 8 | The burger scenario with the exact stock totals at every checkpoint, at engine level |
| `backend/test/http/acceptance-a.http.test.ts` | 14 | The same scenario over HTTP with real sessions, devices, the Simulated POS, the worker and the live stream |
| `backend/test/domain/acceptance-b.test.ts` | 27 | Changes, cancellations, remakes, a cook reporting a mistake at their own station (three portions, never four), counts, corrections, conversions, races, retries, rollback |
| `backend/test/http/acceptance-b.http.test.ts` | 22 | Access and devices, POS delivery faults, live stream recovery, restart, resumed setup, device time zones, recovery drill |

Also run on GitHub Actions on every push ("Backend" workflow, Linux, Node 22, PostgreSQL 16).

### Acceptance A totals (observed, engine and HTTP level)

Beef in kg, buns each: on hand / reserved / available.

| Checkpoint | Beef | Buns |
| --- | --- | --- |
| Held | 5.000 / 0 / 5.000 | 10 / 0 / 10 |
| Both released | 5.000 / 0.300 / 4.700 | 10 / 2 / 8 |
| First started | 4.850 / 0.150 / 4.700 | 9 / 1 / 8 |
| Duplicate start, or Assembly starts the same burger | unchanged | unchanged |
| Second started | 4.700 / 0 / 4.700 | 8 / 0 / 8 |
| Both ready and handed off once | 4.700 / 0 / 4.700 | 8 / 0 / 8 |
| One replacement released after handoff | 4.700 / 0.150 / 4.550 | 8 / 1 / 7 |
| Replacement started, finished and handed off | 4.550 / 0 / 4.550 | 7 / 0 / 7 |

Also proven there: a missing Assembly task prevents handoff; two handoffs sent at the same time
produce one; replaying the same POS delivery changes nothing; the final state is one sale, two
runs, two handoffs and three portions that used stock, each traceable to a person; the state
survives a restart of the API and worker.

### Recovery drill

```bash
./scripts/recovery-drill
```

One test, passed. It backs up a location's database mid-service, keeps working, restores the
backup into a new database, and checks that the restored copy starts fenced: a new authority
epoch, old devices and commands refused, open orders and stock held for review, and normal work
resumed only after each decision is recorded. It passed with `pg_dump` and with the copy-based
backup used where `pg_dump` is not installed (`RELAY_BACKUP_MODE=copy`).

## iOS

### Build and unit tests

"iOS" workflow, job "Build and unit tests", macOS 26 runner, Xcode 26.6.

| Check | Result |
| --- | --- |
| Debug build for the simulator | Passed |
| Release build | Passed |
| Release build contains no developer code (Simulated POS, fixture sign-in, local server address) | Passed |
| Unit and contract tests on an iPhone simulator (20 tests) | Passed |

The contract tests decode the 44 recorded server responses in `contracts/fixtures`, so the app
and the server cannot drift apart unnoticed. The same 20 tests also pass on Linux
(`RELAY_FIXTURES_DIR=$PWD/contracts/fixtures swift test --package-path ios/CoreCheck`).

### UI tests on two simulators

Command (on a Mac), from the repository root:

```bash
./scripts/ios-test ui                    # everything, one stage after another
./scripts/ios-test ui --group=phone      # one group; CI runs the four groups side by side
```

It starts the local stack on its own disposable database, boots an iPhone and an iPad simulator,
and drives the real app against the real server. On GitHub this is the job "Two-simulator
acceptance and UI tests".

Latest complete run: 51670448908 (commit 2a3d0a7). Not yet all passing.

| Test | Device | Result in run 51670448908 |
| --- | --- | --- |
| First launch reaches the server | iPhone, iPad | Passed |
| Reconnect, catch-up after an outage, background and return, changed order, revoked device | iPad | Passed |
| Owner tour: every management area, a delivery and a stock count | iPad | Passed |
| Owner tour | iPhone | Passed |
| Acceptance A, line device and pass device at the same time | iPhone + iPad | Passed the first five stock checkpoints, then failed when the app was reopened (see below) |
| Onboarding from a clean install | iPhone | Failed at choosing the POS location (see below) |
| Larger text, dark appearance, accessibility audit | iPhone, iPad | Failed (see below) |

Acceptance A totals observed on the simulators in that run (beef kg, buns each; on hand /
reserved / available), each equal to the required value:

| Checkpoint | Beef | Buns |
| --- | --- | --- |
| Start | 5.000 / 0 / 5.000 | 10 / 0 / 10 |
| Held (the pass device showed the held ticket without refreshing) | 5.000 / 0 / 5.000 | 10 / 0 / 10 |
| Both released | 5.000 / 0.300 / 4.700 | 10 / 2 / 8 |
| Same POS delivery replayed | 5.000 / 0.300 / 4.700 | 10 / 2 / 8 |
| First started | 4.850 / 0.150 / 4.700 | 9 / 1 / 8 |
| Assembly starts the same burger | 4.850 / 0.150 / 4.700 | 9 / 1 / 8 |
| Second started | 4.700 / 0 / 4.700 | 8 / 0 / 8 |

The remaining checkpoints (ready, handoff, replacement, final state) have not yet been reached
on the simulators; they pass at engine and HTTP level.

What the failures were, and what was changed (not yet re-run):

- **Acceptance A, reopening the app.** After the app was closed and reopened the device was no
  longer paired. The test build was unsigned, and an unsigned app has no keychain, so the
  pairing was held in memory only. Simulator builds are now signed ad hoc, a unit test
  (`KeychainTests`) proves a saved value survives, and a failed save is logged.
- **Onboarding.** A real gap. The synthetic POS merchant has two locations, and the app had
  no screen for choosing between them, so setup could not continue in the app. The POS screen
  now lists the provider's locations, maps the chosen one and imports its menu, and offers a
  menu update afterwards. A new server route supplies the list; a backend test covers it.
- **Earlier runs.** Held tickets are shown at the pass and not on station screens (the test
  had expected otherwise); the server refused the simulator's "GMT" time zone (fixed, with a
  test); main buttons were white on light teal in dark appearance (fixed); the Orders list
  broke ticket numbers at the largest text sizes (fixed).

### Accessibility

`RelayUITests/AccessibilityTests` runs the app at an accessibility text size in dark appearance,
keeps a screenshot of ten screens and runs Xcode's accessibility audit on each.

How findings are judged (the test's header says the same):

- These fail the test: a missing or unclear element description, a touch target that is too
  small, conflicting traits, an element the audit cannot detect, and an audit that cannot run.
  None of these has been raised on any of the ten audited screens, on either device.
- Contrast findings are recorded but not used as a verdict. Over three runs in dark appearance
  the audit flagged ordinary white text on the dark card (about 17:1), flagged a different set
  of texts each run, and for most findings could not name the element. Contrast is asserted
  instead by `RelayTests/ContrastTests`, which computes the WCAG ratio of every colour pairing
  the app defines in light and dark appearance (lowest 5.1:1; white on the button fills 7.5:1
  and 5.7:1), and it is read on the screenshots. The audit did find one real contrast problem
  (white on a light teal button in dark appearance); it is fixed and covered by ContrastTests.
- "Text clipped" and "Dynamic Type" findings are raised on standard list rows that the
  screenshots show scaled and unclipped; they are checked on the screenshots instead. Reading
  the screenshots found two real problems, both fixed: a cut-off environment badge and broken
  ticket numbers in the Orders list.

Status: the audit has run on all ten screens on both devices in dark appearance at an
accessibility text size. The test has not yet passed: on the iPhone one audit timed out and
one wait looked for a row that is off screen at that text size (both addressed, not re-run).

## Not run

- **Rams design review.** The project rules ask for a Rams review after UI changes. The Rams
  account has no reviews left; one attempt was made and refused, so Rams has not checked this
  code.
- **Physical devices, a real POS, hosted environments, TestFlight.** Outside this build; each
  needs separate approval.

## Evidence

- GitHub Actions run logs for the "Backend" and "iOS" workflows on `development`.
- Artifacts `ios-ui-evidence-acceptance`, `-phone`, `-owner` and `-accessibility` on the iOS
  run (one artifact, `ios-ui-evidence`, up to run 51708166107): screenshots per test and device, Xcode's screen
  recording of every test, per-test logs, `summary.json`, the observed stock totals at each
  checkpoint, the accessibility audit report, and the API, worker and Simulated POS logs.

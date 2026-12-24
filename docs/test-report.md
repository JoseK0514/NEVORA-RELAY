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
| Backend tests | 68 passed, 0 failed |

The 68 tests:

| File | Tests | What it proves |
| --- | --- | --- |
| `backend/test/domain/acceptance-a.test.ts` | 8 | The burger scenario with the exact stock totals at every checkpoint, at engine level |
| `backend/test/http/acceptance-a.http.test.ts` | 14 | The same scenario over HTTP with real sessions, devices, the Simulated POS, the worker and the live stream |
| `backend/test/domain/acceptance-b.test.ts` | 25 | Changes, cancellations, remakes, counts, corrections, conversions, races, retries, rollback |
| `backend/test/http/acceptance-b.http.test.ts` | 21 | Access and devices, POS delivery faults, live stream recovery, restart, resumed setup, device time zones, recovery drill |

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
./scripts/ios-test ui
```

It starts the local stack on its own disposable database, boots an iPhone and an iPad simulator,
and drives the real app against the real server. On GitHub this is the job "Two-simulator
acceptance and UI tests".

Latest complete run: 51653667587 (commit 4f5662a). Not yet all passing.

| Test | Device | Result in run 51653667587 |
| --- | --- | --- |
| First launch reaches the server | iPhone, iPad | Passed |
| Reconnect, catch-up after an outage, background and return, changed order, revoked device | iPad | Passed |
| Owner tour: every management area, a delivery and a stock count | iPad | Passed |
| Owner tour | iPhone | Passed |
| Acceptance A, line device and pass device at the same time | iPhone + iPad | Failed at the first step (see below) |
| Onboarding from a clean install | iPhone | Failed (see below) |
| Larger text, dark appearance, accessibility audit | iPhone, iPad | Failed (see below) |

What the failures were, and what was changed:

- **Acceptance A.** The line-device test waited for a held ticket on a station screen. The
  server never sends a station work the POS is still holding (its own test says so), so the
  ticket was never going to appear there. The pass device did see it arrive on its own. The
  test now checks the rule as built: the pass sees the held ticket, the station stays empty
  until the POS releases it. Not yet re-run.
- **Onboarding.** A real defect. The simulator reports its time zone as "GMT" and the server
  refused it. The server now accepts every zone name the platform can keep time in and still
  refuses invented ones; a backend test covers both. Not yet re-run on a simulator.
- **Accessibility.** Two real defects found and fixed: main buttons had white text on a light
  teal in dark appearance (now a deep teal in both appearances, 7.5:1), and at the largest text
  sizes the Orders list broke ticket numbers and times in the middle (each now has its own
  line). Not yet re-run.

### Accessibility

`RelayUITests/AccessibilityTests` runs the app at an accessibility text size in dark appearance,
keeps a screenshot of ten screens and runs Xcode's accessibility audit on each.

How findings are judged (the test's header says the same):

- A finding fails the test unless it is one of the following, which are listed in the report
  for review instead: contrast on a disabled control; contrast of content that is scrolled
  under a translucent bar, where the system blurs and fades it; "text clipped" and "Dynamic
  Type" findings, which the audit raises on standard list rows and which are checked on the
  screenshots instead.
- No missing-label, wrong-trait or small-target finding has been raised on any audited screen.
- Colours are also checked without the simulator: `RelayTests/ContrastTests` computes the WCAG
  contrast of every status colour on every surface and badge fill in light and dark appearance
  (lowest pairing 5.1:1) and of white on both button fills.

Status: the audit has run on all ten screens on the iPad in dark appearance at an accessibility
text size; it does not pass yet (see above).

## Not run

- **Rams design review.** The project rules ask for a Rams review after UI changes. The Rams
  account has no reviews left; one attempt was made and refused, so Rams has not checked this
  code.
- **Physical devices, a real POS, hosted environments, TestFlight.** Outside this build; each
  needs separate approval.

## Evidence

- GitHub Actions run logs for the "Backend" and "iOS" workflows on `development`.
- Artifact `ios-ui-evidence` on the iOS run: screenshots per test and device, Xcode's screen
  recording of every test, per-test logs, `summary.json`, the observed stock totals at each
  checkpoint, the accessibility audit report, and the API, worker and Simulated POS logs.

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
| Backend tests | 149 passed, 0 failed |

The 149 tests:

| File | Tests | What it proves |
| --- | --- | --- |
| `backend/test/domain/acceptance-a.test.ts` | 8 | The burger scenario with the exact stock totals at every checkpoint, at engine level |
| `backend/test/http/acceptance-a.http.test.ts` | 14 | The same scenario over HTTP with real sessions, devices, the Simulated POS, the worker and the live stream |
| `backend/test/domain/acceptance-b.test.ts` | 28 | Changes, cancellations, remakes, a cook reporting a mistake at their own station (three portions, never four), counts, corrections, conversions, races, retries, rollback |
| `backend/test/http/acceptance-b.http.test.ts` | 32 | Access and devices, POS delivery faults, live stream recovery, restart, resumed setup, device time zones, recovery drill |
| `backend/test/domain/awkward-moments.test.ts` | 22 | The faults the bug hunt found: changes during a replacement, items released after a handoff, counts between Start and Undo, more than 150 recent orders |
| `backend/test/domain/setup.test.ts` | 8 | The two-part setup, categories to stations, the opening count, the test ticket, names refused in words |
| `backend/test/domain/today.test.ts` | 10 | The Today figures and the lists behind them |
| `backend/test/domain/service-pace.test.ts` | 11 | Start, Ready, Done in that order only; Undo Start: who, for how long, and the stock it returns; the target time and late orders |
| `backend/test/domain/units.test.ts` | 4 | Pounds and ounces to kilograms and back, how amounts are written, and that a weight never becomes a count or a volume |
| `backend/test/domain/pin-rules.test.ts` | 2 | Easy PINs are refused, ordinary ones accepted |
| `backend/test/http/demo-restaurant.http.test.ts` | 10 | The demo restaurant opens ready and stays apart from real ones |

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
| Release build is compiled without `DEBUG`, which the Simulated POS screens and the local server address depend on; two texts from them are looked for in both apps | Passed |
| Unit and contract tests on an iPhone simulator (71 tests) | Passed |

The contract tests decode the 46 recorded server responses in `contracts/fixtures`, so the app
and the server cannot drift apart unnoticed. 66 of the 71 tests also run on Linux
(`swift test --package-path ios/CoreCheck`).

### UI tests on two simulators

Command (on a Mac), from the repository root:

```bash
./scripts/ios-test ui                    # everything, one stage after another
./scripts/ios-test ui --group=phone      # one group; CI runs the four groups side by side
```

It starts the local stack on its own disposable database, boots an iPhone and an iPad simulator,
and drives the real app against the real server. On GitHub these are the four jobs
"UI tests (acceptance, phone, owner, accessibility)".

Latest complete run: 51753219612 (commit 1e1cdd5). Every job passed.

| Test | Device | Result |
| --- | --- | --- |
| First launch reaches the server | iPhone, iPad | Passed |
| Acceptance A, line device and pass device at the same time | iPhone + iPad | Passed, every checkpoint |
| Onboarding from a clean install, resumed, invitation, pairing, wrong PIN | iPhone | Passed |
| Demo restaurant | iPhone | Passed |
| Undo Start | iPhone | Passed |
| Kitchen in Spanish, a cook reports a dropped burger | iPhone | Passed |
| Owner tour: every management area, a delivery in kg and in lb, a stock count | iPhone, iPad | Passed |
| Reconnect, catch-up after an outage, background and return, changed order, revoked device | iPad | Passed on the second try (see below) |
| Larger text, dark appearance, accessibility audit | iPhone, iPad | Passed |

The runner repeats a test only when the simulator or the test program stops responding, never
for a failed check (the warm-up launch is the exception: it may be repeated for any reason). That happened once: the reconnect test's first try hung when the keyboard
opened (the app's event loop did not go idle for 60 s and the query timed out) before the app
had been paired. Both logs are in the evidence.

Acceptance A totals observed on the simulators in that run (beef kg, buns each; on hand /
reserved / available), each equal to the required value:

| Checkpoint | Beef | Buns |
| --- | --- | --- |
| Start | 5.000 / 0 / 5.000 | 10 / 0 / 10 |
| Held | 5.000 / 0 / 5.000 | 10 / 0 / 10 |
| Both released | 5.000 / 0.300 / 4.700 | 10 / 2 / 8 |
| Same POS delivery replayed | 5.000 / 0.300 / 4.700 | 10 / 2 / 8 |
| First started | 4.850 / 0.150 / 4.700 | 9 / 1 / 8 |
| Assembly starts the same burger | 4.850 / 0.150 / 4.700 | 9 / 1 / 8 |
| Second started | 4.700 / 0 / 4.700 | 8 / 0 / 8 |
| Grill ready, Assembly not | 4.700 / 0 / 4.700 | 8 / 0 / 8 |
| Both ready and handed off once | 4.700 / 0 / 4.700 | 8 / 0 / 8 |
| Replacement released | 4.700 / 0.150 / 4.550 | 8 / 1 / 7 |
| Replacement started | 4.550 / 0 / 4.550 | 7 / 0 / 7 |
| Replacement handed off | 4.550 / 0 / 4.550 | 7 / 0 / 7 |

One failure in the run before (51750960640) was the test's own: it began at 3:58 in New York and
the restaurant's day ended at 4:00, so its ticket belonged to yesterday. Test runs now start the
restaurant's day far from the present.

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

Status: passed on both devices in dark appearance at an accessibility text size.

## Web

Command: `cd web && npm run check`. It builds the app, checks types and drives it in Chromium
against the real local server.

| Part | Checks |
| --- | --- |
| Unit tests | 109 |
| Owner: stock, recipes, menu | 120 |
| Owner: today, orders, records, settings | 113 |
| Layout: nothing cut off or overlapping, phone to desktop, up to 200% text | 21 |
| Loading, waiting and confirmation states | 132 |
| Kitchen and pass | 47 |
| Other states | 49 |
| Demo restaurant | 52 |
| Two screens at once | 46 |
| Release build carries no testing tools, fixture password, local address or source maps | 12 |

All passed. Not tried in Safari or Firefox, on a real tablet or phone, or with a screen reader.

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

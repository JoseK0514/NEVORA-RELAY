# Test report

What was run, where, and what came out. Each line names the command so it can be repeated.
Results that depend on a GitHub Actions run name the run; its logs and artifacts are the evidence.

The improvement cycle on branch `relay-readiness` is newer than this page: its checks, runs and commits are in
`docs/review/README.md`. What follows describes `development` at `6788aad`.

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
| Backend tests | 186 passed, 0 failed |

The 186 tests:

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
| `backend/test/domain/improvements.test.ts` | 25 | The 13 approved improvements: closing an old ticket either way, problems that clear themselves, moved work, managers and kitchen staff, and what two reviews found |
| `backend/test/http/access.http.test.ts` | 12 | Passwords, codes and the owner's recovery code, a second location with its own team, whose PIN a manager may set, a screen left alone, one person at a time on a shared screen |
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
| Unit and contract tests on an iPhone simulator (116 tests) | Passed |

The contract tests decode the 46 recorded server responses in `contracts/fixtures`, so the app
and the server cannot drift apart unnoticed. 111 of the 116 tests also run on Linux
(`swift test --package-path ios/CoreCheck`).

### UI tests on two simulators

Command (on a Mac), from the repository root:

```bash
./scripts/ios-test ui                    # everything, one stage after another
./scripts/ios-test ui --group=phone      # one group; CI runs the groups side by side; for a change to the kitchen's screens alone, start the iOS workflow with part `kitchen`
```

It starts the local stack on its own disposable database, boots an iPhone and an iPad simulator,
and drives the real app against the real server. On GitHub each group is a job of its own.

Latest complete run: 51886115547 (commit 6788aad, `development`, with the recovery code). Every job
passed, and every test on its first try. Of 14 timed unlocks, 13 took 1.0 second or less and one 5.4
seconds (on the iPad in the acceptance pair).

| Test | Device | Result |
| --- | --- | --- |
| First launch reaches the server | iPhone, iPad | Passed |
| Acceptance A, line device and pass device at the same time | iPhone + iPad | Passed, every checkpoint |
| Onboarding from a clean install, resumed, invitation, pairing, wrong PIN | iPhone | Passed |
| Demo restaurant | iPhone | Passed |
| Undo Start | iPhone | Passed |
| Kitchen in Spanish, a cook reports a dropped burger | iPhone | Passed |
| An owner who forgot the password gets back in with the recovery code | iPhone | Passed |
| A screen left alone keeps its tickets and asks for a PIN at the next step | iPhone | Passed |
| Owner tour: every management area, a delivery in kg and in lb, a stock count | iPhone, iPad | Passed |
| Reconnect, catch-up after an outage, background and return, changed order, revoked device | iPad | Passed |
| Larger text, dark appearance, accessibility audit | iPhone, iPad | Passed |

The runner repeats a test only when the simulator or the test program does not start or stops
responding (the warm-up launch is the exception: it may be repeated for any reason). A failed
check is not repeated. Up to commit 487568c two cases escaped that rule: the acceptance pair ran
again if one device had a start problem even when the other had failed a check, and "Lost
connection to the application", which an app crash also reports, counted as a simulator problem.
Neither was used in run 51807181744. Both now fail the run, and the logs of every try are kept.

Other runs since the first complete one:

| Run | Commit | Result |
| --- | --- | --- |
| 51770238531 | 0fbb83b | Passed; the acceptance pair needed three starts (the first two found no simulator) |
| 51777771937 | a661071 | Acceptance failed at the PIN screen, before any order was sent; the rest passed |
| 51786588324 | 7e1c382 | The same |
| 51795984029 | 287fe80 | Acceptance passed; macOS ended the iPhone accessibility test program before a test began |
| 51822302095 | ead97c5 | Failed: the owner tour on iPhone stopped before it opened a screen. The test asks the Simulated POS for a ticket, and the server answered 503 after 13 seconds, on a machine with a load of about 250. Everything else passed, the owner tour on iPad included |
| 51827069950 | 315b261 | First join of the 13 improvements. Failed: the owner tour on both devices, because the test closed the export sheet but stayed on the export screen, so it did not find Add location. Everything else passed. Corrected in the test |
| 51837111333 | 89d96dc | Failed: the screen left alone. The recording shows the line about the PIN; the test read the lock beside it instead of the words. Everything else passed. The line is one element now |
| 51854043235 | 1c0b62c | Passed: all 13 improvements, on the join branch. First run in which the screen left alone passed |
| 51850097058 | 87f2c7f | Failed: the same test, and the owner tour on iPhone, where the test tapped a row that lay under the title bar. Everything else passed. The test now scrolls the row clear |
| 51859030713 | 1cc5a92 | Passed, on `development` |
| 51862323827 | 36a1142 | Build and `./scripts/demo` only. Passed |
| 51863310954 | 512715e | Build and `./scripts/demo` only. The build and unit tests passed. The step that checks that the demo app runs failed although it found the app: `grep -q` stopped reading early and the cut-off list counted as an error. Corrected in the step |
| 51867926555 | ba25cc9 | Build, `./scripts/demo`, acceptance, owner and accessibility passed. iPhone part failed: the recovery code test tapped "I saved it" while iOS showed "Save Password?" over it. The owner was already signed in with the new password. Corrected in the test |
| 51879454866 | 6788aad | iPhone part only. Passed, all six tests and the warm-up |
| 51886115547 | 6788aad | Passed, on `development`: every part, with the recovery code |

#### The slow PIN unlock

In the two failed runs the app took 18 to 36 seconds (iPhone) and 8 to 30 seconds (iPad) to go on
after the server had accepted the PIN. Unlock is timed step by step since 287fe80. Of 22 timed
unlocks in the last two runs, that step took 1.2 seconds or less in 21, and 7.2 seconds in one: the
server had answered in 0.46 s and saving the session took 0.02 s, while the machine had a load of
about 520 with two simulators open. In the failed runs both simulators stalled and resumed together.

- Established: the wait is in the app after the server's answer, not in the server or the keychain.
- Likely, not proven: the overloaded test machine causes it. No code that blocks was found.
- Open: it has not been timed on a real iPad. Do that before a pilot.

The tests wait up to 60 seconds for an unlock and report one that takes more than 5.

Acceptance A totals observed on the simulators in run 51807181744 (beef kg, buns each; on hand /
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
| Unit tests | 156 |
| Owner: stock, recipes, menu | 135 |
| Owner: today, orders, records, settings | 252 |
| Layout: nothing cut off or overlapping, phone to desktop, up to 200% text | 29 |
| Loading, waiting and confirmation states | 136 |
| Kitchen and pass | 154 |
| Other states | 57 |
| Demo restaurant | 54 |
| Two screens at once | 47 |
| Kitchen and pass, on the release build | 154 |
| Release build carries no testing tools, fixture password, local address or source maps | 12 |

All passed. Not tried in Safari or Firefox, on a real tablet or phone, or with a screen reader.

An earlier version failed on its first try: on an ingredient's screen the Details row was in view but took
no taps for 20 seconds.

- Established: a row that slides to a new place takes no taps until the browser has finished the
  movement, and at that step the browser had not started it yet in three recorded runs. A movement
  that is kept from starting leaves the row dead in the same way.
- Likely, not proven: the browser left the movement waiting in the failed try. It did not happen
  again in 139 slides and three full runs of that part.
- Changed: such a movement is ended after its time plus 0.4 seconds. The same goes for the fading
  picture of a closed sheet. The owner stock run now keeps every movement from starting at that step
  and gives the row 5 seconds to answer. Without the limit it never does.
- The first version of that test looked once, after a second, and failed once in the full check with
  the limit in place. It is likely that it looked too early on a busy machine: 73 forced stalls under
  load all recovered.

## Not run

- **Rams design review.** The project rules ask for a Rams review after UI changes. The Rams
  account has no reviews left; one attempt was made and refused, so Rams has not checked this
  code.
- **Physical devices, a real POS, hosted environments, TestFlight.** Outside this build; each
  needs separate approval.

## Certificate

A separate reviewing agent certified commit 487568c on December 25, 2026:
**certified with exceptions**, for local development use with synthetic data and the Simulated POS.
It is not a release approval. The exceptions were in the tests and the documents, not in the app:
no browser run opened the web release build; the two retry cases above; no report of a slow unlock;
a race in the unlock helper that could fail wrongly; two outdated statements in the documents. All
five are changed since; the simulator run on that change is recorded in `BUILD-STATUS.md`.

The 13 approved improvements were certified the same day by another separate reviewer: `1c00ef0` with
exceptions, and `6bb0aeb`, where all eight findings were closed, without; the iOS part on the condition
that its simulator run passes. What changed after that, and what was left as it is, stands in
`BUILD-STATUS.md`.

The recovery code (server and web) was cleared by a separate reviewer for the main development version, and
the iOS part on the condition that its simulator run passes; run 51879454866 did. Two small web fixes came
after that review and were checked by the full web run only.

The requirement list R00 to R20 is marked item by item in `requirements-r00-r20.md`.

## Evidence

- GitHub Actions run logs for the "Backend" and "iOS" workflows on `development`.
- Artifacts `ios-ui-evidence-acceptance`, `-phone`, `-owner` and `-accessibility` on the iOS
  run (one artifact, `ios-ui-evidence`, up to run 51708166107): screenshots per test and device, Xcode's screen
  recording of every test, per-test logs, `summary.json`, the observed stock totals at each
  checkpoint, the accessibility audit report, and the API, worker and Simulated POS logs.

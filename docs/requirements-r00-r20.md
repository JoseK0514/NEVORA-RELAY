# Requirements R00 to R20

Each item of the original backlog against what exists on December 26, 2026. Written by the builder of
RELAY, not by the separate reviewer.

What it was compared with: the backlog's titles and dependencies
(`NEVORA-RELAY-implementation-backlog-v0.1.csv`) and the master prompt `START-HERE-RELAY-iOS.md`.
The longer coding plan that the backlog refers to was **not** read for this table, so conditions that
stand only there are not covered.

- **Verified**: works and is tested, with synthetic data, the Simulated POS and simulators.
- **Partial**: the local part is verified; the rest needs something outside this build.
- **Not started**: needs José's approval first.

| Item | What it asks | Status | Evidence, and what is missing |
| --- | --- | --- | --- |
| R00 | Source, acceptance scope and integration target | Partial | Scope and assumptions in `architecture/decisions.md`. Target today is the Simulated POS. **No real POS has been chosen.** |
| R01 | Workspace and executable contracts | Verified | `contracts/` (OpenAPI, command catalog, recorded answers) checked against the running server and by the iOS decoding tests |
| R02 | Schema, migrations, tenant isolation | Verified | 13 migrations from zero in every test run; "the database itself denies by default"; "another business cannot read, change or listen to this one" |
| R03 | Sessions, roles, device enrollment | Partial | `access.http.test.ts`, `acceptance-b.http.test.ts` (sessions, pairing, PIN, throttling, revocation). Accounts are local: **no hosted identity provider and no email.** An owner who forgets the password uses a recovery code (`RecoveryCodeTests` on an iPhone simulator); without that code there is no way back |
| R04 | Command transaction and authority | Verified | Same command twice, lost answer, reused ID, failure at any point rolls back, epochs: `acceptance-b.test.ts` |
| R05 | Configuration, recipes, inventory basics | Verified | `setup.test.ts`, `units.test.ts`, "released demand keeps the recipe version it was frozen with" |
| R06 | Synthetic POS to order | Verified | Signed delivery, stored before the answer, processed later, applied once: `acceptance-b.http.test.ts` |
| R07 | Released quantities become runs and station work | Verified | "only released quantity becomes kitchen work"; Acceptance A |
| R08 | Preparation and stock in one step | Verified | Acceptance A totals at every checkpoint; two stations starting one burger take its recipe once |
| R09 | Readiness, changes, cancellation, remakes | Verified | 2 burgers and 1 replacement take 3 portions; `acceptance-b.test.ts`, `awkward-moments.test.ts` |
| R10 | APIs limited by role | Verified | "every action is limited to what both the person and the device allow" |
| R11 | Live updates, snapshot and replay | Verified | Cursors, expired cursors, missed events; reconnect test on an iPad simulator |
| R12 | Management setup and shared UI | Verified | iOS and web owner screens; onboarding and owner tour on simulators; browser runs |
| R13 | Station and expediter apps | Verified | Acceptance A on two simulators at once; kitchen browser runs. Not tried on a physical device |
| R14 | Counts, waste, inventory screens | Verified | Count during service gives 5.800; waste, spoilage, corrections; kg and lb on both apps |
| R15 | Exceptions, audit, exports, retention | Partial | Exceptions, audit and export are verified. Only the live-update log is trimmed. **How long orders, stock history and audit are kept is José's decision**; nothing deletes them |
| R16 | First real POS adapter | Not started | The adapter interface exists; no real provider is implemented or was contacted |
| R17 | Background work and connection lifecycle | Partial | Retries, interrupted worker, failed work that can be reviewed, connection states: verified with the Simulated POS. **A real provider's limits and outages are not** |
| R18 | Packaged runtimes, qualified profile | Partial | Runs with one command on a Mac. **No hosting, cost or load has been approved or tested** |
| R19 | Fenced restore and recovery | Partial | The local drill passes (`recovery-runbook.md`). **Hosted backups and restore do not exist** |
| R20 | Combined release and handoff | Partial | Reports, walkthrough and a separate reviewer's certificate for local use. **It is not a release:** it waits for R16, R18, R19, physical devices and Apple |

Of the 21 items, 13 are verified, 7 are partial and 1 is not started. H01 to H06 (a hub in the restaurant) apply only if
a hub is chosen. None was.

## What each open item needs from José

| Item | Smallest decision or access |
| --- | --- |
| R00, R16, R17 | Which POS comes first, and access to its test account |
| R03 | An email service, for an owner who loses both the password and the recovery code |
| R15 | How long records are kept |
| R18, R19 | Where RELAY is hosted, and the monthly cost |
| R20 | The items above, a real iPad and iPhone, and an Apple developer account |

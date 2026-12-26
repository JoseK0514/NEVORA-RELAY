# NEVORA RELAY

Kitchen operations and ingredient inventory for restaurants. A POS ticket becomes station work,
station work becomes one handoff, and every portion cooked moves stock once, with a trace from
the balance back to the ticket and the person.

**This is a development build.** Synthetic data, a Simulated POS, local accounts. It contacts no
real POS, takes no payments and sends no messages. It is not deployed anywhere.

## What is here

| Path | What |
| --- | --- |
| `ios/` | Native iOS app (Swift, SwiftUI). iPhone first, adapts to iPad. Open `ios/Relay.xcodeproj`. |
| `backend/` | Fastify API, background worker, Simulated POS, PostgreSQL migrations, tests. |
| `contracts/` | OpenAPI document, command catalog and recorded responses shared by the backend and the app. |
| `scripts/` | The commands below. |
| `docs/` | Decisions, walkthrough, runbooks, test report, build status. |

## Run it on a Mac

Needs Node 22.18 or newer and Xcode. PostgreSQL is not required: if none is found, a
project-local copy is installed inside `backend/node_modules` and its data lives in `.local/`.
Nothing is installed system-wide.

```bash
./scripts/doctor
```

```bash
./scripts/demo
```

`demo` starts PostgreSQL, the API, the worker and the Simulated POS, loads a ready synthetic
restaurant and prints the sign-ins. Then it builds the app and opens it on two simulators of its own,
"RELAY iPhone" and "RELAY iPad". The first time it creates them, which takes about 5 GB together with
the build. Other simulators on the Mac are not used. To work in Xcode instead: `./scripts/demo --xcode`.

Then follow `docs/owner-walkthrough.md` (five minutes).

```bash
./scripts/dev-down
```

## Commands

| Command | What it does |
| --- | --- |
| `./scripts/doctor` | Checks Node, PostgreSQL, ports, Xcode, simulators and free disk space. Changes nothing. |
| `./scripts/dev-up` | Starts the local stack and loads synthetic fixtures. Safe to run again. |
| `./scripts/demo` | `dev-up`, prints the sign-ins, builds the app and opens it on two simulators. `--xcode` opens the Xcode project instead. |
| `./scripts/demo-order` | Sends ticket 0042 (two burgers, held) from the Simulated POS. `./scripts/demo-order release <order>` releases it. |
| `./scripts/sim` | Full control of the Simulated POS: tickets, holds, edits, cancel, refund, resend, skip, out-of-order delivery. Run with no arguments for help. |
| `./scripts/status` | Shows what is running. |
| `./scripts/verify` | Type check, lint, the whole backend suite on fresh databases, and the iOS unit and UI tests on simulators (an hour or more). Fails when a part cannot run. `--no-ui` leaves out the UI tests, `--backend-only` all of iOS. |
| `./scripts/ios-test ui` | Builds the app and runs the two-simulator acceptance and UI tests against the local stack. Needs macOS. |
| `./scripts/recovery-drill` | Runs the restore-and-recover drill on disposable test databases. |
| `./scripts/dev-down` | Stops everything this project started. Keeps the data. |
| `./scripts/reset-dev` | Deletes the local synthetic development databases. Asks for an explicit flag. |

Ports: API 4310, Simulated POS 4311, test mailbox 4313, PostgreSQL 54329 (all on 127.0.0.1). Override with
`RELAY_API_PORT`, `RELAY_SIM_PORT`, `RELAY_MAIL_PORT`, `RELAY_PG_PORT`. See `.env.example`.

Relay sends no mail in this build. Codes and notices it would send are in the test mailbox: open
`http://127.0.0.1:4313` on the machine that runs the server. They are kept in memory only.

## Sign-ins (synthetic, local only)

Printed by `./scripts/dev-up`. They exist only in the disposable local database.

| Who | How |
| --- | --- |
| Owner, Harbor Street Grill | `owner@harbor.example.test` with the fixture password |
| Manager | `manager@harbor.example.test` |
| Kitchen staff | A PIN on a paired device: Gary Grill 4827, Ana Assembly 5913, Fay Fryer 3608 |
| Expediter | Eli Expediter 7306 on a paired device |
| A second, unrelated business | `owner@cedar.example.test` |

Fixture password for every seeded email sign-in: `relay-demo-2026`.

## How it is verified

- Backend: `./scripts/verify --backend-only` (Linux or macOS).
- iOS: GitHub Actions on macOS runners builds Debug and Release, runs unit tests, then runs the
  two-simulator acceptance scenario and the UI tests against a real local API and database.
  Screenshots, recordings and observed totals are kept as the `ios-ui-evidence-*`
  artifacts, one for each of the four groups that run at the same time on separate machines.

Results, commands and evidence paths are in `docs/test-report.md`. What is done and what is not
is in `docs/BUILD-STATUS.md`.

## Limits of this build

- **Simulated POS only.** No real provider is implemented. See
  `docs/provider-capability-matrix.md`.
- **Simulators only.** Not run on a physical iPhone or iPad.
- **Local only.** No hosted environment, no TestFlight, no App Store submission.
- **Local accounts only.** No external identity provider.
- The Release configuration builds, and CI checks that it contains no developer screen or
  fixture text, but it has no server to talk to: `RELAY_ENV=operating` refuses to start.

## Safety rules for contributors

- No secrets in Git. `.local/` and `.env*` are ignored; `.env.example` holds placeholders only.
- Synthetic data only. Do not point this at a shared or production database.
- Stock movements and audit entries are append-only. Corrections are new entries.
- Restaurant rules live in the backend. The app does not re-implement them.

# NEVORA RELAY — build status

Persistent progress checklist. After any context reset: read this file, verify the files exist, and continue from the first unfinished step.

- **Source path (primary copy):** cloud session checkout of `JoseK0514/NEVORA-RELAY` (`/home/user/nevora-relay`)
- **Remote:** https://github.com/JoseK0514/NEVORA-RELAY (public, synthetic data only)
- **Branch:** `development`
- **Simulators:** GitHub Actions `macos-26` runners (Xcode 26.6, iOS 26.x simulators) by owner instruction. The owner's Mac is not used for builds.
- **Master prompt:** `START-HERE-RELAY-iOS.md` (owner's Mac, Codex outputs). v0.2 technical contracts win over v0.1.

## Owner instructions that override the master prompt

1. Run all simulators on GitHub-hosted macOS runners, not the owner's Mac.
2. The repository is public for now so those runners can be used. Nothing secret or real is committed.

## Environment facts

- Container: Node 22.24 (runs `.ts` directly), PostgreSQL 16 at `/usr/lib/postgresql/16/bin`, project-owned cluster on `127.0.0.1:54329` (`.local/pg`, secrets in `.local/secrets.env`, both gitignored).
- Runner `macos-26`: Xcode 26.6, Swift 6.3, Node 24, no PostgreSQL preinstalled (use `@embedded-postgres/darwin-arm64` or brew).
- Ports: API 4310, simulated POS 4311, PostgreSQL 54329.

## Checklist

### Backend
- [x] Schema migrations 001–005 (access, config/inventory, orders/kitchen, stock/delivery, RLS + grants) — apply cleanly to a fresh database
- [x] Exact decimal + unit conversion domain
- [x] Location transaction kernel (runtime lock, epoch, sequence, events, audit, deferred flush, retry)
- [x] Command executor (receipts, request hash, replay, reuse rejection, in-transaction revocation check)
- [x] Stock journal / balances / reservations / negative-stock exceptions
- [x] Kitchen lifecycle (freeze, portions, attempts, runs, handoff, remake, change decisions, replacement run)
- [x] POS order intake (`applyOrderRevision`)
- [x] Inventory commands, configuration commands
- [x] **Acceptance A at engine level: 8/8 pass** (`backend/test/domain/acceptance-a.test.ts`)
- [ ] Acceptance B engine tests (changes, counts, races, fault injection, tenancy)
- [ ] Auth: owner sign-up/sign-in, invitations, device enrollment, PIN unlock, lock, revocation, rate limits
- [ ] Access/team/device/integration commands
- [ ] Queries (session, setup progress, board, overview, orders, inventory, recipes, team, devices, exceptions, audit, daily review, export)
- [ ] Fastify API + OpenAPI + SSE stream + webhook ingress
- [ ] Worker (leased jobs, retries, reconciliation)
- [ ] Simulated POS service + adapter + deterministic CLI
- [ ] Recovery authority registry + restore drill
- [ ] Seed (ready synthetic restaurant + second unrelated business)
- [ ] HTTP-level acceptance tests through simulator → webhook → worker

### iOS
- [ ] Xcode project (iOS 18+, Swift 5 mode, SwiftUI), typed client, Keychain, SSE
- [ ] Access & setup, owner/manager, station, expediter, inventory & recipes, Simulated POS panel (DEBUG only)
- [ ] Unit/contract tests, XCUITests against the real service
- [ ] Two-simulator acceptance on GitHub runner with screenshots + recording

### Tooling & docs
- [ ] `./scripts/doctor`, `dev-up`, `demo`, `demo-order`, `verify`, `dev-down`, guarded reset
- [ ] GitHub Actions: backend verify, iOS build + two-simulator acceptance
- [ ] README, owner walkthrough, decisions, provider matrix, migration/rollback, recovery runbook, test report, evidence index

## Current state

- **Last verified:** `node --test test/domain/acceptance-a.test.ts` → 8 pass, 0 fail. `npx tsc --noEmit` clean.
- **Current failing test:** none
- **Exact next command:** `cd backend && npm run typecheck && node --test --test-concurrency=1 'test/**/*.test.ts'`
- **Next step:** auth + API + SSE, then worker + simulated POS, then Acceptance B tests.
- **Evidence paths:** none committed yet (CI artifacts will be indexed in `docs/evidence/README.md`).

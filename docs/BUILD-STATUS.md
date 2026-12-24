# RELAY build status

This file is the working checklist. After any interruption: read it, check the files it names, and
continue from the first unfinished step.

- **Source of truth:** GitHub `JoseK0514/NEVORA-RELAY` (public for now, so GitHub's macOS runners can run the simulators)
- **Working copy:** cloud session at `/home/user/nevora-relay`; nothing has been placed on José's Mac yet
- **Branch:** `development` (default branch; nothing is merged to `main`)
- **Where simulators run:** GitHub Actions `macos-26` runners (Xcode 26.6, iOS 26 simulators), by José's instruction
- **Local stack ports:** API 4310, Simulated POS 4311, PostgreSQL 54329

## Done and checked

| Step | Evidence |
| --- | --- |
| Schema, command engine, kitchen and stock rules | `backend/test/engine/*.test.ts` (8 pass) |
| HTTP API, sign-in, devices, PIN unlock, live event stream | `backend/test/http/acceptance-a.http.test.ts` (14 pass) |
| Simulated POS service, signed webhook intake, worker, reconciliation code | same HTTP suite; `./scripts/demo-order` |
| One-command local stack, seed, simulator CLI | `./scripts/doctor`, `./scripts/dev-up`, `./scripts/status`, `./scripts/sim` |
| Recorded contracts (OpenAPI, command catalog, 44 responses) | `contracts/`, written by `backend/scripts/contracts.ts` |
| iOS core (client, models, quantities, stream parser) | `ios/CoreCheck` — `swift test` (20 pass, runs on Linux and macOS) |
| iOS app source for every screen | `ios/Relay/` |

## In progress

1. **iOS compiles on the macOS runner** — workflow `.github/workflows/ios.yml`. Fix compiler errors from `gh run view --log-failed`.
2. **Two-simulator Acceptance A through the UI** — `ios/RelayUITests/`, run by `scripts/ios-test` on the runner (iPhone = line device, iPad = pass device).

## Not started

- Acceptance B backend tests (order changes, counts, corrections, races, reconciliation, recovery drill, tenancy, access)
- Stream tests for gaps, expired cursor, revocation
- Owner tour, onboarding and reconnect UI tests with screenshots on both size classes; recording
- Accessibility pass (large text, dark mode, VoiceOver labels) evidence
- Design review with Rams (account has no review credits left — report honestly if it cannot run)
- Docs: README, owner walkthrough, architecture decisions, provider capability matrix, migration and rollback, recovery runbook, test report, evidence index
- Final report (R00–R20 status)

## Next command

```bash
gh run list --limit 3
```

Then `gh run view <id> --log-failed` for the iOS workflow, fix, commit, push.

## Rules that stay in force

- Synthetic data only; the repository is public. No secrets in Git (`.local/` and `.env*` are ignored).
- No merge to `main`, no force-push, no deploy, no real POS, no real messages, no TestFlight.
- The Simulated POS is labelled as simulated everywhere; nothing claims real POS compatibility.
- Bringing commits onto José's Mac needs his review of the commit id and diff first.

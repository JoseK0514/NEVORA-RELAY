# Relay iOS release record

**27 December 2026 · Fictional restaurants only.** Order recovery is implemented on [development](https://github.com/JoseK0514/NEVORA-RELAY/tree/2451848f74e49977f5a9731de10c33895c1e5d35). The tested product revision is `2451848f74e49977f5a9731de10c33895c1e5d35`. No hosting, public page, Apple upload, tester invitation, purchase or live operation was authorized or performed.

| Decision | Answer | Evidence and next gate |
| --- | --- | --- |
| Ready for TestFlight upload | **No** | [Both unsigned archives](#archives-and-signing) lack approved URLs, legal text and a distribution profile. Prove hosted service and signing first. |
| Available to José in TestFlight | **No** | Nothing uploaded, processed, assigned or installed by this effort. [Apple checklist](../apple/submission-draft.md#archive-and-upload-gate). |
| Ready for production approval | **No** | [Simulator only](../provider-capability-matrix.md). Live source, operational controls, restore, privacy and support remain open. |
| Live | **No** | [Operating mode refuses startup](../../backend/src/config.ts#L52). The pre-existing private QA Functions are separate. |

[José’s ten minutes and What to Test](../apple/review-notes.md) · [Hosting and rollback](relay-hosting.md) · [Legal choices](../apple/legal-decisions.md) · [Submission draft](../apple/submission-draft.md) · [Decisions and risks](#decisions-and-risks)

## Source

Working branch `codex/relay-u11-acceptance` starts at `2d26c9b90568a0d9020af7971bc3489316e80543`. Its iOS source equals the reviewed `f4962149002cc38ddce005cdc960af3f68a81995`. The development base was `001fcc0a956742195de655b76d885fec767ba5ef`. Use the candidate and run table below for acceptance, never the old development snapshot. Development is the acceptance line. José owns activation, spending, legal approval and distribution. No production approval is implied.

The readiness tip was 142 commits ahead of development. Its differences after review were documentation only. A fast-forward preserved that work. The three product commits were [22db506](https://github.com/JoseK0514/NEVORA-RELAY/commit/22db506ca8184bc8ac01a8511a299df327ca9193) for worker confirmation and UI, [187307b](https://github.com/JoseK0514/NEVORA-RELAY/commit/187307b24e779c94b2787ea229b2aed6570a023b) for trial isolation, deletion verification and legacy history, and [2451848](https://github.com/JoseK0514/NEVORA-RELAY/commit/2451848f74e49977f5a9731de10c33895c1e5d35) for preserving the ticket number and the demo retry route. No web UI code changed. No main merge.

## Missing POS update (U11)

The old server returned 200 to Fixed for a parked job and moved the open exception to resolved on enqueue. Both failures and the absent follow-up after a manual dismissal were reproduced before editing with a disposable local PostgreSQL database. Run `cd backend && node --test test/http/job-recovery.http.test.ts` after bringing up the isolated PostgreSQL cluster. The five cases check both HTTP reads, attempted and repeated manual resolution, the board, stock, repeated failure, denied actions, restart, concurrent actors, an expired lease, replay, one new ticket, one changed ticket and an unavailable reconciliation.

| Authoritative state | What to show | Permitted actions |
| --- | --- | --- |
| needs_review | Failed · needs review | A person with exceptions.manage can retry. Accepted or dismissed with a reason closes just the notice. Failed work remains. |
| pending | Retry queued | Wait for the worker. No manual closure or duplicate retry. |
| leased / retry_wait | Retrying / waiting to retry | Refresh until the worker finishes. No manual closure or duplicate retry. |
| succeeded | Processed by the server | Only a worker with the current lease may finish the job and close its open notice as reprocessed. Check the board and any separate routing exception. |

GET /exceptions retains sourceType, sourceId and the original history. It adds nullable jobState and uses orderReference for a recognizable failed ticket when available. The location and business must both match. GET /integration keeps pending and leased manual retries in failedWork. pos.retryJob returns a queue receipt only. A repeat with the same command ID replays its receipt. Another command racing it gets JOB_NOT_FAILED. exceptions.resolve returns 422 JOB_UNRESOLVED for a manual fix or an in-flight disposition. Old clients can continue to read the response. Deploy the server first. An older server without jobState leaves the new app pointing to Failed work.

After a previously accepted or dismissed job is retried, its earlier note remains in history. A separate follow-up is open until confirmed. A stale or duplicate revision can finish intake without changing the board, so the app never promises that a new ticket was created. Ambiguous revisions and unavailable reconciliation connections require review. A job finalized on older code may have false history. Before rollout, compare old job notices against jobs and the board, preserve the audit record and requeue unresolved work from Failed work. Never bulk replay orders.

### What the two screens showed

Run `./scripts/ios-test ui --group=recovery` in an isolated checkout. Its conductor can pause and drain the synthetic worker on loopback. There is no hosted fault-control endpoint. On the compact phone and iPad mini, the POS failure for **0407** remained visible through a second failure. With the worker paused there was no order and on-hand stock stayed 5 kg and 10 buns. The successful worker made one ticket. One Start left 4.850 kg, 9 buns and zero reserved. A separate regression checks applying a revision to an existing ticket.

| Manager | Paired Grill |
| --- | --- |
| [Failed](screens/u11-01-failed.png) → [Queued](screens/u11-02-queued.png) → [Confirmed](screens/u11-03-confirmed.png) | [While waiting](screens/u11-04-waiting.png) → [One ticket](screens/u11-05-arrived.png) |

The reviewer restaurant uses a different fixture, **103**. On two isolated PostgreSQL 17.12 servers with locally trusted TLS, the actual acceptance migration and private reviewer jobs each ran twice. The API, background worker and loopback simulator started without migration credentials. Orders 101 and 102 were present and 103 was parked. Replaying the same retry and restarting the service left three unique orders and one confirmed resolution. A separate owner session set a PIN and paired Grill. The station saw a restricted board with 103 at table 7. Replaying Start and Ready left 5.850 kg of beef and 39 buns from 6 kg and 40 buns. Prep completed both items. Replaying Hand off left one handoff. Owner sign-out kept the station restricted. The disposable clusters were stopped and removed.

This was a local HTTP exercise with certificate-verified database connections, local test DNS and isolated ports. It did not test public HTTPS, cellular, provider grants, external mail or physical devices. The [reviewer setup regression](../../backend/test/http/acceptance-host.http.test.ts) covers the repeatable fixture. The [ten-minute guide](../apple/review-notes.md) uses its actual quantities.

## Verified runs

The following results refer to product revision `2451848` unless explicitly marked otherwise. The Core suite overlaps with the app suite. Language repeats, infrastructure warm-ups and retries are separate.

| Check | Evidence |
| --- | --- |
| [Backend and contracts](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52067276505) | Type check, lint, PostgreSQL tests 237/237, zero skipped. OpenAPI and commands regenerated cleanly. Five [job recovery cases](../../backend/test/http/job-recovery.http.test.ts). Existing unused parameter warning at [service-pace.test.ts:38](../../backend/test/domain/service-pace.test.ts#L38). |
| [Migration and recovery](../recovery-runbook.md#2a-verify-account-deletions-before-starting-any-public-service) | Disposable 013 → 014–017, rollback and restore tests. A backup preceding a deletion failed the comparison as intended. A fresh dump and restore retained the anonymized history. Never reopen an old copy on a missing journal. Managed restore is pending. |
| [Shared web compatibility](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52067276492) | 174 unit tests and 1,193 checks across 14 browser groups against a real isolated backend. Includes release, Spanish, sign-in, legal, keyboard, owner, kitchen and joined workflows. Optional cross-browser smoke job skipped on push. |
| Local Xcode 27.2 (27B52), iOS 27.0 | Swift package 166 XCTest + 3 Swift Testing. Simulator 185 XCTest + 3 Swift Testing, including 11 English layout tests. Separate Spanish (Puerto Rico) layout pass 11/11. No skips. Spanish check covered 1,414 catalog entries, 1,786 source literals and 1,417 compiler keys. |
| Local recovery | iPhone SE (3rd generation, 375 pt) and iPad mini (A17 Pro), English, both warm-ups and both recovery tests passed on the first run. [Test code](../../ios/RelayUITests/AcceptanceTests.swift#L290). |
| [Combined iOS workflow](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52067276564) | See the individual job results below. |

### Simulator jobs

Combined workflow in progress. Keep the full result distinct from local checks.

### Earlier runs

[Kitchen, acceptance and accessibility](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52055945630) and [owner](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52055956793) were on `e4ae131`. Both omitted Build by selection. Kitchen and accessibility passed. The first acceptance attempt hit accessibility IPC timeouts. The retry reported PIN timeout on an already unlocked Pass and the line device timed out waiting for its partner. Check the later attempts separately.

Earlier successful slices were [build](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52052145608) and [changed orders](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52052158513) on `e4ae131`, [phone](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52048077912) on `f866271` and [account](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52048598287) on `6354676`. Only the selected groups ran. The earlier phone measured the three enclosing overview rows at 370 × 62 pt and both daily buttons at 165 × 44 pt. [Branch iOS](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52064761816) was stopped in favor of development. [Earlier development iOS](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52066675008) and [web](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52066675005) were superseded. No cancelled run counts as a pass.

## UI and accessibility

* **U01–U08.** [Tracker](ux-reviews.csv) and [changed-order tests](../../ios/RelayUITests/ChangedOrderTests.swift) cover allergy changes after Start, choices, Keep as made, same-name dishes, ingredient labels, handoff and replacement. KitchenWork, LargeTextLayout, Contrast and OwnerWork tests check allergy totals, darker gray and blocked resolutions. The transaction tests check authorization, retries and quantities. No UI approval was inferred from a screenshot.
* **U12.** The same reading test failed on the old Spanish titles and passed with the shared wrapping title. The 375 pt renderings use the real sheet with representative input. [Connect before](screens/before-layout-es-sheet-connect-large.png) and [after](screens/after-layout-es-sheet-connect-large.png), [pair before](screens/before-layout-es-sheet-pair-large.png) and [after](screens/after-layout-es-sheet-pair-large.png). At maximum text, [connect before](screens/before-layout-es-sheet-connect-accessibility5.png) and [after](screens/after-layout-es-sheet-connect-accessibility5.png), [pair before](screens/before-layout-es-sheet-pair-accessibility5.png) and [after](screens/after-layout-es-sheet-pair-accessibility5.png).
* **U13.** Keep the [reserved Undo row](../../ios/Relay/Features/Kitchen/KitchenViews.swift#L1259) for the longest alternate action. Reclaiming that height on expiration would shift the next button under a finger. [Height assertions](../../ios/RelayTests/LargeTextLayoutTests.swift#L100) allow at most one point of drift through queued, preparing, ready and expiry states, with one and two portions, including expanded rows after starting. The primary controls remain full width.
* **R16.** [Invite](../../ios/Relay/Features/Admin/TeamAndDevices.swift#L234) shows the missing name, email, support reason and permission next to their controls. Use the [server’s 10–300 Unicode scalar requirement](../../backend/src/app/handlers/access.ts#L43), including reasons shorter than three. Role changes and corrections are tested at [OwnerWorkTests.swift:267](../../ios/RelayTests/OwnerWorkTests.swift#L267). [Onboarding](../../ios/RelayUITests/OnboardingTests.swift#L117) exercises entry and creation without external email.
* **R02, R05, R06, R11.** Semantic warning color with words and a symbol, Reduce Motion on loading and confirmation effects, My account as the primary no-location action, and persistent PIN names and rule. The contrast tests exercise both appearances with increased contrast. Real speech and motion checks remain open.
* **Rams.** [All 31 original decisions](relay-rams-follow-up.csv) and [individual rerun dispositions](relay-rams-reruns.csv). Five retained changes, five measurements or speech checks and 21 prior dismissals. Thirteen quick-review requests including reruns across edited SwiftUI files. Requested `via=rules`. The connector returned results without confirming its engine. The shared usage balance cannot attribute the exact debit. No new paid plan or overage was authorized. All 49 returned observations have a disposition. These are code observations, separate from device results.
* **Swift isolation.** [AppModel](../../ios/Relay/App/AppModel.swift#L273) now requires decoded values to be Sendable across all four asynchronous API boundaries. Concurrency checks remain on. The four warnings did not recur in Xcode 27.2. Xcode still reported an App Intents metadata skip because the app does not link that framework. CI also reported a Node 20 action runtime deprecation.

## Access and account lifecycle

The older [A01–A11 tracker](05-authentication.csv) records the starting point. Current server evidence is in the 237-test run, including [accounts](../../backend/test/http/accounts.http.test.ts), [access](../../backend/test/http/access.http.test.ts) and [pairing](../../backend/test/http/acceptance-b.http.test.ts). Use the simulator job table for device-side results. The local TestMailbox is an inbox simulator. The trial launcher explicitly disables email.

| Check | Automated coverage | Still requires external verification |
| --- | --- | --- |
| A01 password | Same account and permissions. Neutral failures. | Password autofill on personal hardware. |
| A02 confirmation | Expired, wrong and reused codes, confirming and changing a mailbox. | Approved provider, domain, allowlisted inbox. |
| A03 email sign-in | Same identity, resend delay, expiry, language and paste. | Actual delivery and one-time-code autofill. |
| A04 create password | Existing passwordless identity stays in the same restaurant. | Hosted verification path. |
| A05 change password | Current password, other sessions end, recovery code replaced. | Physical second device. |
| A06 forgot password | Neutral response, expiring email code, old sessions end. | Delivered email and bounce handling. |
| A07 owner recovery | Single use, replacement, role separation, missing receipt message. | Private recovery handling for an owner who lost every factor. |
| A08 Face ID | AppLock state, covering content, cancellation and sign-out using a stand-in. | Actual biometric unlock, refusal, changed enrollment and fallback. |
| A09 staff PIN | Name and role, lock, idle timeout, handover, revoked permissions, PIN replacement, no automatic ticket action and station limits. | Real shift and shared manager-device policy. |
| A10 trusted device | Explicit trust, 30-day expiry and remote revocation. | Personal-device persistence with actual distribution signing. |
| A11 other sessions | Current login retained, other logins revoked, separate kitchen pairing preserved. | Repeat with two physical devices after the hosted trial starts. |

[Account UI exercises](../../ios/RelayUITests/AccountTests.swift#L278) include owner transfer, closure and deletion. Migration 017 anonymizes actor and membership labels, including prior deletions. User-entered free text can still contain names. The [restore comparison](../../backend/src/db/restore-check.ts#L29) checks migration integrity, identity, sessions, PINs and attribution. It does not supply lost transactions or independently prove the completeness of a journal.

## Archives and signing

Both schemes were archived for generic iOS devices from a clean export of `2451848f74e49977f5a9731de10c33895c1e5d35`, Xcode 27.2, SDK 27.2, arm64, minimum 18.0, `com.nevora.relay`, version **0.1.0 (1)**. These are **unsigned engineering artifacts**. The Mac evidence directory relative to the isolated worktree is `../evidence/unsigned-final/`.

| Scheme | Artifact | Executable SHA-256 |
| --- | --- | --- |
| Relay Acceptance | `Acceptance-unsigned.xcarchive` | `5674be972d2d1b357156bdde8cb7de4757fbfbbccf06a66bfec7e9dfd7937aea` |
| Relay | `Release-unsigned.xcarchive` | `1abcbf23be862138c45feafb5763eb9c537f2e0099f1700e2589f71101ea082d` |

Same app source, device families 1 and 2, two app icon PNGs and asset catalog, Spanish resources, iPhone portrait and both landscapes, all four iPad orientations. All 11 non-executable files matched byte for byte across the two app bundles, including Info.plist, the manifest and legal resource. Both icon sizes in both builds have no alpha. No ATS exception, local endpoint, known debug strings or test controls were reported. The only localhost literal belongs to the [rejected host list](../../ios/Relay/Core/ServerAddress.swift#L14). The binary hashes differ. Both configuration files still yield empty HTTPS values. The intended endpoint separation cannot be proved until real hosts are supplied. Draft legal copy remains bundled and hidden. No distribution profile or signed entitlements were available.

Six preflight tests passed. Technical mode listed five pending conditions per archive. Normal preflight refused both as expected. No approved `--host --privacy --support --build` check has passed. Neither a local identity nor an archive created with signing disabled establishes distribution eligibility. Three local development identities and one distribution identity were visible, with no dedicated profile for this ID among eleven local profiles. No authenticated app record or build train was accessible. The last reported direct device install was `com.nevora.relay.dev` build 3. Installation of 4 was unconfirmed. Both are unrelated to the upload number. Follow the [signing and upload procedure](../apple/submission-draft.md#archive-and-upload-gate).

## Decisions and risks

Severity describes the affected release gate. A production-only item does not prevent the fictional trial.

| Gate and owner | Where and how to see it | Consequence | Next action and required proof |
| --- | --- | --- | --- |
| Blocker · José authorizes, Codex operates | [Acceptance.xcconfig:6–11](../../ios/Config/Acceptance.xcconfig#L6). Proposed API, privacy and support hosts did not resolve. Earlier Functions are partial. | An installed archive cannot reach a kitchen. | Confirm no newer host, then authorize [one isolated trial within the stated cap](relay-hosting.md#decision-for-josé). Verify TLS, ingress, restricted grants, migrations, backup, restore, alerts, stream, worker, cellular reconnect and ticket 103. Retain an approved URL and dated results. |
| Blocker · José and legal reviewer | [content.mjs:9](../../legal/content.mjs#L9) is unapproved. Generate and check both languages. | Release hides draft text and the browser route cannot be verified. | Review [open terms](../apple/legal-decisions.md#open), approve accurate text, then authorize publication separately. Verify six HTTPS pages and actual support routing. Record version and links. |
| Blocker · José or Apple account holder, then Codex | [Project:428–445](../../ios/Relay.xcodeproj/project.pbxproj#L428), [Release:462–479](../../ios/Relay.xcodeproj/project.pbxproj#L462). Empty team, working build 1, unsigned bundles. | No valid upload or install. | Verify team, agreements, permanent ID, record, distribution chain, role and next unused number privately. Archive with approved addresses, inspect signature, entitlements and profile, run strict preflight and supply exact digest before requesting upload. |
| Blocker · José separately controls upload and access | [Submission gate](../apple/submission-draft.md#archive-and-upload-gate), [preflight:126](../../scripts/release-preflight#L126). No candidate was sent. | No TestFlight build is available. | Recommend José alone as the first internal tester if eligible, with automatic distribution off. After separate authorizations record processing, group access, visible build and installed version. |
| High · Codex and device operators | [DeviceOwner:23](../../ios/Relay/App/DeviceOwner.swift#L23), [legal link:93](../../ios/Relay/Features/Access/LegalViews.swift#L93), [PIN:431](../../ios/Relay/Features/Access/AccountViews.swift#L431), [invite:250](../../ios/Relay/Features/Admin/TeamAndDevices.swift#L250). Simulated authentication and automation lack human speech. | Cannot certify real unlock, spoken focus, narrow multitasking or usability during service. | Run the [physical checklist](relay-device-session.md) with an uncoached cook and manager, native Spanish reviewer, Face ID fallback, real keyboard, maximum type, VoiceOver, both orientations, Split View, Reduce Motion and cellular. Retain sanitized results and issues. No participant contacted. |
| High for mail features · José and Codex | [Trial API:15](../../backend/src/acceptance/main.ts#L15). Sign in and inspect the unavailable email methods. | No hosted email verification, email recovery, or proof of delivery. | Use pre-provisioned password accounts for the first trial. Approve a sandbox and recipients separately. Prove delivery and suppression on the authorized path before enabling email. |
| High for production · José and Codex | [Manager mode:233](../../backend/src/app/handlers/access.ts#L233), [station policy tests](../../backend/test/http/acceptance-b.http.test.ts#L207). Select manager instead of station when pairing. | Owner PIN can have broader powers on a manager device. Total loss of recovery factors also needs a support policy. | Use station pairing for the trial. Recommend password reauthentication for owner-only actions before live use. Decide proof of ownership and escalation for complete lockout. Require role and recovery tests. |
| Blocker for production · José selects workflow, Codex implements | [Provider matrix:7](../provider-capability-matrix.md#L7), [config.ts:52](../../backend/src/config.ts#L52). Operating mode refuses startup. | No real restaurant intake. | Decide source independently of the trial. Require an authorized sandbox, provider conformance, change and cancellation replay, reconciliation, failure recovery and stock proof. |
| Blocker for production · operations and privacy owners | [Release.xcconfig:7](../../ios/Config/Release.xcconfig#L7), [restore check:29](../../backend/src/db/restore-check.ts#L29), [legal choices:34](../apple/legal-decisions.md#L34). Restore a backup preceding deletion on a disposable target. | Access or deleted identity could return without complete recovery. Retention automation and export are incomplete. | Keep the service fenced. Require deletion evidence, expiry and retention implementation, monitored restore drills, support coverage, operating isolation and [rollback rehearsal](relay-hosting.md#fencing-backup-and-rollback). |
| Medium · Codex and release owner | [Submission worksheet](../apple/submission-draft.md#business-and-disclosure-decisions), [legal draft:9](../../legal/content.mjs#L9). No listing was submitted. | App Store answers remain provisional. | Confirm actual processors and data map, support and review contact, app availability, distribution, pricing, export and age questionnaire against the signed product. Hold publication until separately authorized. |

## Resume and rollback

1. Fetch the remote and preserve any newer development work. Compare `git diff 2451848f74e49977f5a9731de10c33895c1e5d35 HEAD -- backend contracts ios/Relay ios/Config ios/Relay.xcodeproj scripts legal`. Record differences. Any product fix after acceptance needs a new candidate and relevant retesting.
2. Use an isolated checkout and disposable ports. Pin the exact revision. Run backend and contracts, Swift package, simulator unit and Spanish layout suites and each group via `./scripts/ios-test ui --group=<group>` for phone, owner, kitchen, acceptance, account and accessibility. Changes run on phone with kitchen and on iPad with owner. Use `changes` or `recovery` for focused reruns. Never update screenshots to hide a failure.
3. After separate authorization, follow the [hosting procedure](relay-hosting.md#deployment-procedure-after-approval). Prove the restored trial and worker before distributing a client. Use the [review notes](../apple/review-notes.md) and [archive procedure](../apple/submission-draft.md#archive-and-upload-gate).
4. No deployed environment was changed here. For a failed first launch, close ingress, stop writers, preserve receipts, suspend the trial and verify data before reopening. Never revert to the false-closure behavior or restore an old operations copy over a newer journal. Keep the prior private QA stack independent. If a beta was distributed, obtain approval to expire it and revoke access. Before any production promotion compare to the exact accepted revision, seal the approved rollback point and run the [separate production checks](relay-hosting.md#production-stays-separate).

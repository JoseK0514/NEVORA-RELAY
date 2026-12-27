# Relay iOS release record

Working branch `codex/relay-u11-acceptance` starts at `2d26c9b90568a0d9020af7971bc3489316e80543`. Its iOS source equals the reviewed `f4962149002cc38ddce005cdc960af3f68a81995`. The development base was `001fcc0a956742195de655b76d885fec767ba5ef`. Use the candidate and run table below for acceptance, never the old development snapshot. Development is the acceptance line. José owns activation, spending, legal approval and distribution. No production approval is implied.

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

## Local evidence and next checks

Use `./scripts/ios-test ui --group=recovery` on an isolated checkout for the manager phone and paired grill iPad. Test-only worker controls are loopback-only in the conductor. No production fault route exists. The UI tests use synthetic fixtures. Run the server, contract and iOS workflows after any change. The simulator screenshots under `screens/*-layout-es-sheet-*` use the actual shared SwiftUI form with representative input at 375 pt. The same optical text test failed on both old titles at default and maximum size, then passed. U13 keeps the height needed for the largest Undo or Not ready action. LargeTextLayoutTests compares the row height through Start, Ready and expiration with one and multiple portions.

Neither a simulator test nor the previous dev build 4 is a signed acceptance archive. Hosted HTTPS, real Apple identifiers and profiles, the approved legal pages and human-device checks remain release gates. Keep real email, customer data and real POS traffic off.

# Architecture decisions and pilot assumptions

Development build of NEVORA RELAY, iOS first. Everything here is a **pilot assumption**: a
reversible default chosen so the build could proceed. None of it is a commitment to a hosting
provider, an identity provider or a real POS.

Where the handoff documents disagree, the v0.2 documents (`detailed-architecture-v0.2`,
`technical-contracts-v0.2`) win on technical questions, and `START-HERE-RELAY-iOS.md` wins on
execution and platform scope.

## 1. Scope of this build

| Decision | Detail |
| --- | --- |
| Client | One native iOS app (Swift, SwiftUI): iPhone first, and the same app adapts to iPad. A web app (`web/`) on the same server for every other tablet, phone and computer. No native Android or desktop client. |
| Backend | One Fastify (TypeScript) API, one background worker, PostgreSQL. Runs locally. |
| POS | A deterministic **Simulated POS** behind the same adapter boundary a real provider will use. No real provider is contacted. |
| Data | Synthetic only. The app and the API both label themselves "Development". |
| Excluded | Real payments, payroll, customer ordering, reservations, automated purchasing, multi-location transfers, POS write-back, the conditional local hub (H01–H06). |

## 2. Authority and data ownership

1. **One central API authority, one writer per location.** Every change to a location goes
   through one command endpoint and one transaction that takes the location's lock, checks the
   authority epoch, applies the change, appends stock movements, records the receipt and the
   outgoing event, and commits. Nothing writes kitchen or stock state any other way.
2. **Businesses and locations are separate.** A business owns memberships; a location owns
   stations, stock, orders and devices. Two unrelated businesses are seeded and cross-business
   access is tested to read as "not found".
3. **Row-level security is default-deny.** The API connects as a non-owner role (`relay_app`).
   Every table has a policy keyed on the business and location set for the current transaction.
   Tests check that a pooled connection reused by another tenant sees nothing of the first.
4. **The recovery registry lives in a separate database** (`relay_control_dev`). It records the
   highest epoch ever issued and the highest sequence acknowledged to clients for each location,
   so it survives a restore of the operational database.

## 3. Identity, sessions and devices

1. **Named local accounts.** Owners and managers sign in with email and password. There is no
   role picker on the client; the server decides the role from the membership.
2. **Kitchen and expediter staff work only on a paired device.** They never get a password
   session (`DEVICE_REQUIRED`). They unlock a paired device with their own PIN.
3. **Device enrollment is separate and revocable.** A manager creates a pairing code (shown
   once, stored hashed, single use, expiring). The device then holds its own token.
4. **Every operation is limited to what both the person and the device allow.** A grill cook on
   a grill tablet sees grill work. The owner unlocking a station tablet also gets only what a
   station tablet may do. A correct PIN does not open a device for stations the person is not
   assigned to.
5. **Invitations are redeemed locally.** The inviter passes the code on in person; no message
   is sent by this build.
6. **Lock, idle lock, sign out and revocation act on the server.** A revoked session fails its
   next request and its live stream is closed with `session.revoked`. Someone removed from one
   restaurant stays signed in to their others: only that restaurant's stream is closed, with
   `location.closed`. The same event closes a demo restaurant that was started over.
7. **Support access** is a separate role limited to diagnostics, requires a reason and an end
   time, and is audited.
8. **Fixture sign-ins** (`relay-demo-2026`, the seeded PINs) exist only in the disposable local
   database created by `./scripts/dev-up`. They are not in the iOS app or the web
   release build. The iOS Release configuration leaves out the developer screens; CI looks for two
   texts from those screens in both apps, and for the fixture password in the web release build.

## 4. Kitchen rules

1. A ticket held at the POS creates no kitchen work and reserves nothing.
2. **Reserve on release.** When a quantity is released, the recipe version in force is frozen
   onto each portion and its ingredients are reserved.
3. **Consume once, when preparation first begins.** The first station to start a portion turns
   that portion's reservation into consumption. A second start, or another station starting the
   same portion, changes nothing.
4. One active fulfillment run per order. No partial handoff. One readiness unit per started
   portion.
5. Handoff needs every required station task ready, no unresolved change and no released item
   without a station (someone can settle such an item without the kitchen). Two concurrent
   handoffs produce one.
6. A remake after handoff is an authorized action with a reason. It opens a second run; the
   original handoff stays visible.
   A replacement answers no part of the order, so later POS changes never add the original
   quantity to it. An item that was held at the POS and is released after a handoff opens its own
   later run; an item added after a handoff stays a decision for the pass.
7. Changes that arrive after preparation started are never applied silently. They become a
   decision (keep, replace, cancel) and prepared food needs a disposition (waste, comped, staff
   meal, served anyway).

## 5. Stock rules

1. Quantities are exact decimals in the database, decimal strings over the API and `Decimal`
   on iOS. No binary floating point touches a quantity.
2. The stock journal is append-only. The runtime role cannot update or delete a movement.
   Corrections are new, linked movements.
3. On hand, reserved and available are stored and shown separately.
4. **Negative balances are allowed**, with a manager-visible warning, because a kitchen cannot
   stop cooking when the estimate is wrong.
5. Balances derived from recipes are labelled estimates. A count is what makes them facts.
6. A count captures the expected balance at a cutoff plus the ledger sequence. Movements after
   the cutoff are carried forward when the count is finalized. A count is finalized once. If
   timing is ambiguous the count becomes "Needs recount" instead of guessing.

## 6. POS intake

1. Provider interface is versioned. The Simulated POS has its own wire format and its own
   order state; the adapter translates it to canonical orders.
2. The simulator feeds the same path a real provider would: authenticated webhook on the raw
   bytes → stored in the inbox before acknowledging → leased job → adapter → reconciliation. It
   never inserts tickets or stock directly.
3. Stable event keys make redelivery a no-op. Older revisions are recorded as stale. An
   ambiguous revision raises an exception for a person.
4. Jobs are leased, retried a bounded number of times with backoff, and end in "needs review"
   where a person can retry them.
5. Reconciliation keeps a cursor per connection and recovers deliveries that never arrived.
6. A missing field and an explicitly cleared field are different values in the canonical model.

## 7. Live updates

Snapshot, then cursor, then server-sent events. Each message names the cursor the client was
last told, including across events the client is not allowed to see, so a client can detect a
gap. Expired, foreign or malformed cursors are answered with `reset.required`. There is **no
offline mutation queue**: an action that did not reach the server is shown as pending and is
retried with the same command id, never silently replayed later.

## 8. Recovery

A restore is treated as "history may be missing". The recovery tool needs written fencing
evidence, asks the separate registry for a new epoch, quarantines open orders and every
balance, and blocks normal work until a person records a decision for each. See
`docs/recovery-runbook.md`.

## 9. Decisions made during this build that differ from the handoff

| Topic | Handoff said | What was done | Why |
| --- | --- | --- | --- |
| Remote repository | "Do not create a remote" | Public GitHub repository `JoseK0514/NEVORA-RELAY` | José's instruction during the build, so simulators can run on GitHub macOS runners. Only synthetic data and no secrets are committed. |
| Where simulators run | On José's Mac | On GitHub Actions macOS runners | José's instruction during the build. The Mac was not modified. |
| Local hub (H01–H06) | Conditional | Not built | Out of scope for the iOS-first development build. |
| Hosted identity | Selected identity integration for hosted acceptance | Local accounts only | No identity provider has been approved. `RELAY_ENV=operating` refuses to start. |

## 10. Known differences between v0.1 and v0.2 left open

These are recorded, not resolved, because resolving them needs a product decision:

- v0.1 describes an optional on-premises hub that keeps a kitchen running without internet.
  v0.2 describes a central authority. This build follows v0.2; a restaurant without internet
  cannot take actions (it sees the last state, marked stale).
- v0.1 assumes POS write-back of "ready" status in places. v0.2 and the master prompt exclude
  write-back. The provider interface reserves the capability flag and reports it as `false`.
- The first real POS provider is not chosen. Nothing in this build is evidence about any real
  provider's behavior.

## 11. The thirteen improvements José approved (December 25, 2026)

How each one works is in [thirteen-improvements.md](thirteen-improvements.md). The decisions that
are his, or that change an earlier rule:

| Topic | Decision | Whose |
| --- | --- | --- |
| A shared screen nobody touches | Tickets stay visible after 15 quiet minutes. The PIN is asked for only when someone acts. A device in manager mode still locks. This replaces the earlier rule that the screen locks. | José |
| Closing an old ticket | A manager or the owner, with one answer: it was cooked (ingredients are deducted) or it was not (nothing is deducted for portions nobody started). What was already deducted stays deducted. | José |
| What "quiet" means | No tap and no new order for 15 minutes. | Engineering, told to José |
| Changing how a dish is set up | New orders follow the new setup. Tickets already in the kitchen keep their stations and number of portions; only their missing recipe is filled in. | Engineering |
| Choosing a new password on an invitation | Only for someone this restaurant already knows, who has no active access that uses a password, and only when the person who invited them manages the team everywhere they work. | Engineering |
| People at another location | Looked after by whoever manages that location, also when the manager has full team access here. | Engineering |

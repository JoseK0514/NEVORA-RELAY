# The thirteen improvements: how they behave

Approved by José on December 25, 2026 (items 1 to 13 of `docs/review-list.md`). The server side is
in migration 010 and the handlers named here; iOS and web show the same behaviour. Exact payloads
are in `contracts/commands.json` and `contracts/openapi.json`, recorded answers in
`contracts/fixtures/`.

## 1. A kitchen screen left alone

José's rule: tickets stay visible after 15 quiet minutes, and the PIN is asked for only when
someone taps to act.

- Quiet means 15 minutes with no tap and no new order: a screen that keeps receiving tickets stays
  unlocked, as it did before.
- `pinRequired` in `GET /session` and `GET …/board` says the screen was left alone. The stream says
  `session.idle` once and stays open; tickets keep arriving.
- Any command, and any read other than board, session and events, answers 423 `PIN_REQUIRED`. The
  session is not ended. 423 `SESSION_LOCKED` still means locked: show the unlock screen.
- Station and pass devices only. A manager's shared device still locks, because it shows stock,
  sales and people. The Lock button still puts the tickets away.
- In the apps: a calm line says the PIN is asked for when someone acts. A tap on an action opens the
  PIN over the board (choose the person, type the PIN). After it, the tapped action is carried out
  if the ticket is still as it was; otherwise the board just shows what is there now. Closing the PIN
  changes nothing.
- A new ticket makes one soft sound for each arrival, however many portions, never when the board
  first loads or after a reconnect that brings back tickets already seen. It carries a "New" mark
  until somebody starts something on it or two minutes pass. A switch on the device turns the sound
  off. The screen stays awake while a board is open, and only then.

## 2. Tickets nobody tapped

- `kitchen.closeTicket {runId, outcome: "cooked" | "not_cooked", disposition?, versions}`. Needs
  `exceptions.manage` (managers and owners). Only for a ticket past the late target.
- Cooked: every portion never started deducts its recipe once, and the order counts as sent out. No
  name or time is recorded for the cooking. Not cooked: portions nobody started deduct nothing and
  release what they held; `disposition` says what happened to food already started. What was already
  deducted stays deducted in both.
- `runs[].canClose` in the order detail says whether to offer it; `closedOutcome` and `closedBy`
  say what happened. A closed ticket has no time (`seconds` and `late` are null) and does not count
  in averages. A later change in the POS never sends the whole order again: more food asks a
  person, and so does any change to food that was cooked. Taking away or changing what was never
  cooked needs no answer.
- `GET …/today`: `oldTickets` lists open tickets from an earlier day; `tickets[].closedByManager`.

## 3. A second location

`POST /businesses/{businessId}/locations {locationName, timezone, serviceDayCutoff?}`, owner only,
from their own sign-in, not in the demo restaurant. It starts empty. One person has one role in a
restaurant, whichever locations they work at (`ROLE_DIFFERS`). Removing someone from one location
leaves the others (`stillAtAnotherLocation`).

## 4 and 8. Problems

- `exceptions.routeItem {exceptionId, stationIds}` for an `UNROUTED_ITEM`: sets the item's stations
  and sends every order of the last 18 hours that waits for it, plus this one. `ordersSent` says how
  many. `ITEM_NOT_IN_MENU` means: refresh the menu first (`menuItemId` is null in the list).
- `config.mapMenuItem` and `config.routeCategory` do the same for waiting orders (`ordersUpdated`).
- Only what was waiting changes. Tickets in the kitchen stay at their stations and keep their number
  of portions, by the portion or by weight as they were first sent, and an item someone settled another way stays settled. New orders follow the new setup.
  `orders.reprocess`, asked for by a person, uses the menu's stations as they are now.
- A dish without a recipe is one problem (`MISSING_RECIPE`), and one with an undecided modifier is
  one (`UNMAPPED_MODIFIER`). It clears itself when the recipe covers it. Portions nobody started take
  the new recipe; those already started keep what they used.
- `GET …/exceptions` gives `itemName`, `menuItemId` and `recipeId`, so the problem opens the right
  recipe or dish.

## 5. Undo

- Hand off: `kitchen.undoHandoff {runId, versions}` within 30 seconds, by the person who tapped it.
  Offered while `run.undoHandoffUntil` on the board is in the future.
- Ready: `tasks[].undoReadyUntil`, taken back with `kitchen.recallTask`, for a whole row at once.
- Stock does not move in either.

## 6. Managers and kitchen staff

New permission `team.kitchen`, in every manager's access. `access.setPin` and
`access.revokeMember` for kitchen and pass staff of their location, nobody else. `GET …/team` with
only that permission lists only those people, without emails (`canManageAll` false); each member has
`canSetPin`, `canRemove` and `canResetPassword`.
- A PIN opens the shared screens of every location its person works at. So whoever sets one must look
  after that person at all of those locations; otherwise the answer is 403 `WORKS_ELSEWHERE` and
  `canSetPin` is false. The owner can always.

## 7. Passwords

- `POST /auth/password {currentPassword, newPassword}`: other password sign-ins end, this one stays.
  Codes made earlier to replace the password stop working.
- `access.createPasswordReset {membershipId}` (owner only) returns a code shown once, valid for one
  hour, to hand over in person. `POST /auth/password/reset {code, password}` uses it and signs in.
  Refused when the account also belongs to another restaurant.
- `POST /auth/invitations/redeem` takes `newPassword: true` from someone who worked here before and
  no longer has access anywhere, and from kitchen and pass staff invited to a second location, who
  only ever type a PIN, when whoever invited them manages the team everywhere they work. Otherwise
  a manager of one location could take over a cook's PIN at another.
- An owner has nobody to ask, so the account has a recovery code (added later, at José's request).
  It comes with `POST /auth/signup`, is shown once and only its hash is kept. `POST
  /auth/recovery-code/use {email, code, password}` signs in with a new password, ends the other
  password sign-ins and answers with the next code. `POST /auth/recovery-code {password}` makes a new
  one in place of the last. `POST /auth/recovery-code/saved {code}` records that its owner wrote it
  down; until then Setup says "Not saved yet". Tries are counted per address, not per email, so that
  nobody can shut an owner out by guessing.
- A new password always ends the code before it, because somebody who knew the old password may have
  made it. An owner who changes the password is shown the next code in the answer. A manager has none:
  not from an account made before joining, and not through a demo restaurant.
- A sign-in or a password change that was checked against the old password is refused once that
  password has been replaced, also when both happen at the same moment.
- Limit: an owner who loses both the password and the code has no way back without email, which is not
  approved.

## 9. Moving a station's work

`config.moveStationWork {fromStationId, toStationId, futureOrders}` (`config.manage`). Work already
started keeps who and when; stock does not move. Where the other station already has a part of the
portion, it does both, and the portion is ready only when all of it is.

## 10 to 13. Screens only

- 10: the export asks for the day and sends `serviceDay`.
- 11: on the pass, the station stands on the item's row. An unfinished part of an order says "Being
  made" in a calm colour and turns amber only when the order is late.
- 12: Today starts with one sentence from `attention`: `lateNow`, `oldTickets`, `needsDecision` and
  the rest, or that nothing needs attention.
- 13: iOS types the PIN on a large keypad with Unlock under it, as the web does. Unlock works from four
  digits. It is never sent by itself: PINs have 4 to 8 digits, and sending early would count as a
  failed try for people with a longer one.

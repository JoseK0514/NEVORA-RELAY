# What to improve next

From the gap review and the user experience review of commit 487568c (December 25, 2026). Both only
reported. José approved items 1 to 13 the same day; how each one works now is in
[thirteen-improvements.md](architecture/thirteen-improvements.md), and what was checked is in the
[test report](test-report.md). Items 14 to 18 are not approved. The tables below describe the
application as it was before that work.

"Seen" means it was made to happen. "Read" means it was confirmed in the code. "Reported" means a
reviewer found it and it was not checked a second time. All of it is about both iOS and web unless
it says otherwise.

## Before a real kitchen uses it

| No. | What happens now | What would change | Size | Basis |
| --- | --- | --- | --- | --- |
| 1 | After 15 minutes with no tap and no order, the next order locks the kitchen screen instead of showing the ticket. New tickets make no sound, and nothing keeps the screen awake. | The board stays visible and the PIN is asked for when someone acts. A soft sound, a mark on new tickets, and the screen stays on. | Medium | Seen on web with the limit set to 1 minute; read for the sound and the screen |
| 2 | A ticket can only be closed by tapping every portion. Tickets the kitchen never tapped stay on the board the next day, and Today does not count them. | A way for a manager to close old tickets, with a clear choice about stock for food that was cooked. | Medium | Read |
| 3 | An owner cannot add a second location. Only needed for a restaurant with two. | Add a location in Setup. | Medium | Reported |

## Slows people down

| No. | What happens now | What would change | Size | Basis |
| --- | --- | --- | --- | --- |
| 4 | A problem says what to do but not where. After a dish gets its station, the order must be retried on another screen. | One button that chooses the station and retries the order. | Medium | Reported |
| 5 | Hand off has no undo, and a row of several Ready portions is undone one by one. | A short Undo after both, as Start has. | Medium | Read |
| 6 | Without the owner, a manager cannot reset a PIN or remove someone who left, though the app says "Ask a manager". | Managers can do both, for kitchen staff only. | Small | Read |
| 7 | Someone who left and returns needs their old password. A signed-in person cannot change their password. | Change password, and a safe way back in. | Medium | Read for returning; reported for the change |
| 8 | A dish with no recipe adds one problem for every order line, and they do not clear themselves. | One problem for each dish, cleared when the recipe is added. | Small to medium | Read; the clearing is reported |
| 9 | Tickets cannot be moved to another station, though the app says "Finish or reroute them first". | Move a station's open tickets to another one. | Medium | Reported; the message is read |
| 10 | The export covers today only. | Choose the day. The server already can. | Small | Read |
| 11 | The pass says the same thing twice, and shows amber "Missing" on orders that are seconds old. | Station on the item's row, "Being made" in a calm colour, amber only when late. | Medium | Reported |
| 12 | Today does not say if something needs attention now. | One sentence on top, such as "3 orders are late right now." | Small to medium | Reported |
| 13 | iOS: the PIN uses the system keyboard and a separate Unlock button. | The large keypad the web has. | Medium | Reported |

## Small

| No. | What happens now | Basis |
| --- | --- | --- |
| 14 | The recipe editor says a "Not decided" modifier blocks tickets. It does not: the kitchen goes on and the stock is an estimate. | Read |
| 15 | iOS: a row on the station board grows when another station is ready. | Reported |
| 16 | An ingredient cannot be renamed or retired in the apps. | Reported |
| 17 | Wording: "Exceptions" and "problems", "ticket" and "order", "1 devices", "Fewer Burger are wanted". | Reported |
| 18 | The recovery runbook names a tool that has no command. | Reported |

## Needs its own approval

Real POS, hosting, TestFlight and the App Store, password reset by email, hardened browser sign-in,
tests on real devices.

## New ideas, outside the current scope

Sold-out signal, costs and suppliers, a closing checklist, co-owners. (Spanish for the owner screens was on this list and is done.)

# RELAY for the browser

The kitchen and pass screens of RELAY at `/`, and the owner's and manager's screens at `/owner`,
for any tablet, phone or computer with a browser. They talk to the same server as the iOS app, with the same commands, and shows the same words (English
and Spanish from one shared table, `scripts/lib/spanish.mjs`).

**What is here:** pairing a screen with a code, unlocking with a PIN, the station ticket (grouped
rows, per-portion controls, totals strip, report a mistake), the pass ticket (what each station
still owes, changes, remakes, hand off, replacement), live updates, and catching up after the
connection drops.

**At `/owner`:** sign in, set up a restaurant, or accept an invitation; Today and the list behind
each of its numbers; orders and one order in full; right now, station by station; the daily
review; the live kitchen; and Setup with the team, devices, own PIN, POS connection, restaurant
settings, exceptions, audit log, exports and recovery. Each person sees what the server lets them
see. Open screens reload by themselves when something changes. These screens are in English only.

**What is not here:** hosting, deployment, and hardened browser sign-in. This runs on a
development machine against synthetic data only.

## Run it

```bash
./scripts/dev-up          # from the repository root: the server and its database
cd web && npm install
npm run dev               # http://127.0.0.1:4320
```

Create a pairing code as a manager (Devices in the iOS app, or the API), enter it in the browser,
then choose who is working and enter their PIN. Owners and managers sign in at
http://127.0.0.1:4320/owner with their email and password.

## Check it

```bash
npm run typecheck
npm test                  # grouping, totals, the pass's "missing" list, stream parsing, Spanish coverage, command retry
npm run build && npm run e2e
npm run e2e:owner-day     # the owner's day, people, POS and records
```

`npm run e2e` starts the real server on a disposable database (`relay_test_webkitchen`), opens a
line screen and a pass screen in Chromium at once, and walks a ticket through: two burgers, one
dropped and remade (three portions used, never four, checked against the server's stock
numbers), hand off, a server outage, Spanish on a phone-sized screen, dark mode. On every screen
it measures that each control is at least 44 by 44 CSS pixels and that text meets WCAG AA
contrast. It stops a running development stack first and leaves it stopped. Screenshots and
the list of checks go to `web/e2e/out/kitchen` (not committed).

`npm run e2e:owner-day` does the same for the owner's screens on `relay_test_webday`: it compares
the numbers on screen with the server's answers, works a day while the screens are open, invites
and removes a person, pairs and removes a device, sets up a new restaurant, stops and restarts the
server, and measures every screen on a tablet and a phone, in light and in dark. Its output goes to
`web/e2e/out/owner-day`.

## How it is put together

- `src/kitchen.ts`: how portions become rows and totals. A port of `ios/Relay/Core/KitchenWork.swift`,
  tested with the same cases.
- `src/api.ts`: requests. A command keeps one ID across retries and asks the server what happened
  before sending again, so a lost answer cannot apply an action twice.
- `src/live.ts`: the board and its event stream, with reconnects.
- `src/model.ts`: pairing, unlocking, locking.
- `src/ui/`: the kitchen's screens and the shared parts (buttons, badges, sheets, icons).
- `src/owner/`: the owner's side. `model.ts` is the session and the open restaurant, `router.tsx`
  the addresses, `kit.tsx` what every screen is built from. `day/` holds the day, people, POS and
  records, with its wording in `day/words.ts`; `stock/` holds inventory, recipes and the menu.

The development server forwards `/api` to the RELAY server, so the browser and the API share an
origin and the server needs no cross-origin setting.

## Known limits

- The device token is kept in the browser's local storage and the PIN session in session
  storage. That is acceptable on a development machine and is not the final design for a
  restaurant's tablets.
- The owner's session is kept in the browser's session storage, so it ends with the tab. It is a
  development-only limit too: a hosted version needs a cookie the page's scripts cannot read.
- The server does not announce a redeemed invitation or a newly paired device. Team and Devices
  read their list again every five seconds while a code is waiting.
- Sentences the server writes (refusals) and names a restaurant typed (items, stations) are shown
  as they are stored, in English, also in Spanish mode.
- Tested in Chromium only. Safari and Firefox are untested.

# RELAY for the browser: kitchen and pass screens

The line screen and the pass screen of RELAY, for any tablet or phone with a browser. It talks
to the same server as the iOS app, with the same commands, and shows the same words (English
and Spanish from one shared table, `scripts/lib/spanish.mjs`).

**What is here:** pairing a screen with a code, unlocking with a PIN, the station ticket (grouped
rows, per-portion controls, totals strip, report a mistake), the pass ticket (what each station
still owes, changes, remakes, hand off, replacement), live updates, and catching up after the
connection drops.

**What is not here:** owner and manager screens, hosting, deployment, and hardened browser
sign-in. This runs on a development machine against synthetic data only.

## Run it

```bash
./scripts/dev-up          # from the repository root: the server and its database
cd web && npm install
npm run dev               # http://127.0.0.1:4320
```

Create a pairing code as a manager (Devices in the iOS app, or the API), enter it in the browser,
then choose who is working and enter their PIN.

## Check it

```bash
npm run typecheck
npm test                  # grouping, totals, the pass's "missing" list, stream parsing, Spanish coverage, command retry
npm run build && npm run e2e
```

`npm run e2e` starts the real server on a disposable database (`relay_test_webkitchen`), opens a
line screen and a pass screen in Chromium at once, and walks a ticket through: two burgers, one
dropped and remade (three portions used, never four, checked against the server's stock
numbers), hand off, a server outage, Spanish on a phone-sized screen, dark mode. On every screen
it measures that each control is at least 44 by 44 CSS pixels and that text meets WCAG AA
contrast. It stops a running development stack first and leaves it stopped. Screenshots and
the list of checks go to `web/e2e/out` (not committed).

## How it is put together

- `src/kitchen.ts`: how portions become rows and totals. A port of `ios/Relay/Core/KitchenWork.swift`,
  tested with the same cases.
- `src/api.ts`: requests. A command keeps one ID across retries and asks the server what happened
  before sending again, so a lost answer cannot apply an action twice.
- `src/live.ts`: the board and its event stream, with reconnects.
- `src/model.ts`: pairing, unlocking, locking.
- `src/ui/`: the screens.

The development server forwards `/api` to the RELAY server, so the browser and the API share an
origin and the server needs no cross-origin setting.

## Known limits

- The device token is kept in the browser's local storage and the PIN session in session
  storage. That is acceptable on a development machine and is not the final design for a
  restaurant's tablets.
- Sentences the server writes (refusals) and names a restaurant typed (items, stations) are shown
  as they are stored, in English, also in Spanish mode.
- Tested in Chromium only. Safari and Firefox are untested.

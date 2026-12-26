# RELAY for the browser

The kitchen and pass screens of RELAY at `/`, and the owner's and manager's screens at `/owner`,
for any tablet, phone or computer with a browser. They talk to the same server as the iOS app, with the
same commands, and show the same words. Someone whose browser asks for Spanish first reads all of it in Spanish,
everybody else in English. The Spanish comes from one shared table, `scripts/lib/spanish.mjs`; what only the
browser says is in `src/spanish-web.ts`, and the server answers with its own sentences in Spanish.

**What is here:** pairing a screen with a code, unlocking with a PIN, the station ticket (grouped
rows, per-portion controls, totals strip, report a mistake), the pass ticket (what each station
still owes, changes, remakes, hand off, replacement), live updates, and catching up after the
connection drops.

**At `/owner`:** sign in with a password or an emailed code, set up a restaurant, or accept an invitation; Today and the list behind
each of its numbers; orders and one order in full; right now, station by station; the daily
review; the live kitchen; and Setup with the team, devices, own PIN, POS connection, restaurant
settings, exceptions, audit log, exports and recovery. Inventory with counts, waste, pack sizes and
stock history; recipes; the menu, stations and routing; and the setup checklist in two parts, up to
the first ticket and the opening count. Each person sees what the server lets them see. Open
screens reload by themselves when something changes, and leave what someone is typing alone.

**Accounts:** "Forgot password?" leads to one page with every way back in: a code by email, the owner's
recovery code, a code from the owner, and what to do when a recovery code is lost. *My account* in Setup has the email
(confirm or change it), the password (create or change it), the recovery code, where one is signed in, and deleting the
account, with a choice for each restaurant to hand it over or close it. Somebody without a restaurant reaches the same
page. Whatever needs email is left out when the server says it cannot send any (`meta.email.available`).
A sign-in ends with the tab, or stays for 30 days when that is chosen. Face ID does not apply to the
browser. The kitchen's PINs and pairing are separate from all of this. The contract is `docs/architecture/accounts.md`.

**The demo restaurant:** a ready kitchen with sample orders, for showing Relay and training staff,
the same as in the iOS app. It is offered to someone without a restaurant and in Setup. Every owner
screen of it says it is a demo.

**What is not here:** signing up with an emailed code (the server offers it, this client asks for a password), hosting, deployment, and hardened browser sign-in. This runs on a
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
npm run check             # everything below; about seventeen minutes with two runs at a time
```

It runs the type check, the unit tests and the build, then the twelve browser runs side by side, and
prints one line for each. The kitchen runs twice, the second time on the release build
(`kitchen-release`), which has no testing tools. It uses the project's own PostgreSQL (`RELAY_PG_PORT`, 54329 unless set),
starts it if needed and stops it only if it started it. A port that belongs to another PostgreSQL is
refused. Each run has its own servers, ports (twenty each from `RELAY_CHECK_PORT`, 4400) and
disposable databases, so a development stack can stay up. `npm run check -- joined demo` does only
those runs; `RELAY_CHECK_JOBS` sets how many go at once. Logs: `.local/web-check`.

The browser runs need Playwright 1.63.0 and its Chromium where Node finds them:
`npm install --global playwright@1.63.0 && playwright install chromium`, with `NODE_PATH` set to
`npm root --global`.

One at a time, after `npm run build:development`. A run started this way stops a development stack that is
running and leaves it stopped:

| Command | Database | What it walks through |
| --- | --- | --- |
| `npm run e2e` | `relay_test_webkitchen` | A line screen and a pass screen at once: a ticket from start to hand off, a server outage, Spanish on a phone. |
| `npm run e2e:owner-day` | `relay_test_webday` | The day, orders, people, devices, POS and records, compared with the server's answers; a new restaurant; an outage; every screen on tablet and phone, light and dark. |
| `npm run e2e:owner-stock` | `relay_test_webstock` | Inventory, counts, waste, recipes, menu and stations; setting a restaurant up on a phone. |
| `npm run e2e:joined` | `relay_test_webjoined` | One owner from signing up to the first ticket, stock numbers, and from stock history to the order; typing left alone by live updates; focus; the page's language. |
| `npm run e2e:account` | `relay_test_webaccount` | A person's own account: signing in with an emailed code, staying signed in, the ways back in, a new password, the email, a first password, where one is signed in, an invitation for somebody who was here before, and deleting an account whose answer gets lost. Codes are read from the server's test mailbox (the API's port + 3) by the run, never by a page. |
| `npm run e2e:smoke` | `relay_test_websmoke` | The shortest way through the kitchen and the owner's side, for other browsers. See below. |
| `npm run e2e:layout` | `relay_test_weblayout` | Whether everything fits: every screen and sheet on tablet and phone, both ways round, with text at 100% and 200%, with ordinary and very long names, the kitchen in English and Spanish. Also what is there only for a moment: placeholders, long waits, failures, messages, the reconnect notice. No text cut off, nothing on top of something else, nothing left behind a bar, nothing wider than the screen. |
| `npm run e2e:spanish` | `relay_test_webspanish` | The owner's and the manager's side in Spanish: every screen and sheet, the pages before signing in, the demo, placeholders and messages, on tablet, phone and small phone. Fails for any sentence in English and for anything that does not fit. |
| `npm run e2e:demo` | `relay_test_webdemo` | The demo restaurant: opening it, sample orders, training, starting over, on to a real restaurant and back. |
| `npm run e2e:states` | `relay_test_webstates` | Waiting and moving, with answers held back: nothing on any screen jumps while it loads, while tickets come and go or while the connection is down; titles are right from the start; one tap sends once; back finds the list where it was. |
| `npm run e2e:feedback` | `relay_test_webfeedback` | Every kind of confirmation appears once, in a live region, says what changed, covers no control and leaves with a fade; every kind of sheet leaves with a fade and gives the keyboard back; tablet and phone, light and dark, reduced motion. |

`e2e`, `e2e:owner-stock`, `e2e:joined` and `e2e:demo` each cook two burgers and one replacement, and
check with the server that three portions are used, never four. All of them measure screens: every
control at least 44 by 44 CSS pixels, text in WCAG AA contrast, nothing cut off, covered or wider than the screen (`e2e/fit.mjs`).
Screenshots and the list of checks go to `web/e2e/out/` (not committed).

## Browsers

The long runs use Chromium. `e2e:smoke` goes once through both sides in another engine:

```bash
playwright install firefox webkit                                # once, on your own machine
npm run build:development
RELAY_BROWSER=firefox npm run e2e:smoke                          # or webkit
RELAY_BROWSER=firefox RELAY_BROWSER_PATH=/usr/bin/firefox npm run e2e:smoke
```

The last line uses a Firefox as anybody has it, over WebDriver BiDi, where Playwright's own cannot be installed. On
GitHub, start the workflow *Web* by hand with "Only the short run in Firefox and WebKit" ticked; the pictures
are kept with the run. Playwright's WebKit is the engine of Safari, not Safari on an iPad.

## How it is put together

- `src/kitchen.ts`: how portions become rows and totals. A port of `ios/Relay/Core/KitchenWork.swift`,
  tested with the same cases.
- `src/api.ts`: requests. A command keeps one ID across retries and asks the server what happened
  before sending again, so a lost answer cannot apply an action twice.
- `src/live.ts`: the board and its event stream, with reconnects.
- `src/model.ts`: pairing, unlocking, locking, and the PIN asked for over the board of a screen left alone.
- `src/arrivals.ts`: which tickets are new, for the sound (`src/ui/chime.ts`) and the "New" mark.
- `src/ui/`: the kitchen's screens and the shared parts (buttons, badges, sheets, icons).
  `wait.tsx` holds what is shown while something loads or is sent, and how things move.
- `src/calm.ts` and `src/slots.ts`: when the page may move. A ticket that leaves keeps its place, and
  a change from another device waits, until no finger is on the screen.
- `src/owner/`: the owner's side. `model.ts` is the session and the open restaurant, `session.ts` what a sign-in
  leaves in the browser, `SignIn.tsx` the pages before it, `code.tsx` the one step that asks for a code, `router.tsx`
  the addresses, `kit.tsx` what every screen is built from, `skeleton.tsx` its shape while it loads,
  `demo.tsx` the demo restaurant. `day/` holds the day, people, POS and
  records, with its wording in `day/words.ts`; `stock/` holds inventory, recipes and the menu.

The development server forwards `/api` to the RELAY server, so the browser and the API share an
origin and the server needs no cross-origin setting.

## Known limits

- The device token is kept in the browser's local storage and the PIN session in session
  storage. That is acceptable on a development machine and is not the final design for a
  restaurant's tablets.
- The owner's session is kept in the browser's session storage, or in local storage when it is to stay for 30 days. It is a
  development-only limit too: a hosted version needs a cookie the page's scripts cannot read. What is stored
  and what hosting needs: `docs/review/web-session-storage.md`.
- The server does not announce a redeemed invitation or a newly paired device. Team and Devices
  read their list again every five seconds while a code is waiting.
- Names, notes and reasons somebody typed are shown as they are stored, also in Spanish; a suggested reason is kept
  in the language it was chosen in. Exports have their English column names, and the simulator is in English only.
- The long runs use Chromium. Firefox and WebKit have had the short run only, and no run has used Safari itself or a
  real tablet.

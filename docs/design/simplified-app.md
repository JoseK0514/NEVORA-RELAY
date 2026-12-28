# The simplified app: what each screen becomes

Approved by the owner. iPhone, iPad and web get the same screens, names and order. Every function stays
reachable. Each person sees what they do today; what is arranged once lies one tap deeper.

Untouched on purpose: the cook's and the pass's screens, the PIN before someone acts on a shared screen,
allergy warnings, the pass's choice when an order changes after cooking started, and the questions
before something is deleted or a ticket closed.

Rules for every screen: a sentence only where a person would do the wrong thing without it. Short, active
words, English and Puerto Rican Spanish. A page opens complete and nothing moves afterwards. Permissions
stay exactly as they are: a row shows only for someone who may open it. Keep existing test identifiers on
the controls that survive. Nothing says demo, sample, simulated or synthetic.

## 1. Setup

| Row | Second line | Opens |
|---|---|---|
| Menu | Dishes, stations and recipes | §3 |
| Team and devices | People, PINs, kitchen screens | §6 |
| Restaurant | Hours, late time, POS, locations | the settings form, then rows POS connection and Add location |
| My account | Password, PIN, sign out | My account, with My PIN and Sign out inside |
| More | Practice kitchen, audit log, export, recovery | the rows below |

- With several locations, the first row is the current location and opens Switch location.
- More: Setup checklist, Solved problems, Audit log, Export, Recovery, Support access, Practice kitchen.
- On a shared device there is no My account: Setup shows My PIN and Lock device instead. Both end the session.
- In the practice kitchen its own section stays on top: send an order, reset, use your own restaurant.
- "Your recovery code isn't saved yet." stays on the My account row until it is saved.

## 2. Today

1. **Needs you.** One row per thing, most urgent first, with what to do as its button: late orders, open
   tickets from an earlier day, changes waiting for a decision, the POS, each open problem with its own
   fix (§8), stock running low, recovery, and the setup checklist until it is complete. At most five, then
   "See all". With nothing to do, one calm line.
2. **The day.** The date with a control for the day before and the day after (never past today). Four
   numbers, each opening its list: Orders, Average time, Late, Remakes and waste. Orders opens the
   searchable list. An earlier day shows what Daily review shows, in place.
3. Gone as rows: Running low (it is in Needs you and in Inventory), items that track stock (it is in Menu),
   Orders, Right now, Daily review.
- "Right now, station by station" moves to the Kitchen tab: a toolbar button "Stations" for whoever may
  see it now. It keeps the tiles per station and the ones for held, ready and handed off, and drops what Today shows.

## 3. Menu

One screen in place of Send the menu to stations, Menu and routing, Recipes for your best sellers, and the
Recipes row in Inventory.
- Search on top. First section "Needs a station" while there is one; each row has "Choose station".
- Then one section per category. Its header names its stations ("Burgers · Grill") and has a "Stations"
  button for the whole category (config.routeCategory). A dish shows its recipe's ingredients, or
  "No recipe · stock not tracked". A badge only for a missing station.
- A dish opens one sheet: stations, then its recipe (choose one, write one, or edit it), then how it is sold.
- Two rows at the end: Stations (add, rename, move work, remove) and All recipes (also those not on the menu).
- "12 of 40 dishes track stock" is one quiet line under the search. A filter shows those without a recipe.
- Somebody who may see recipes and not edit the menu reads the same screen without the controls.

## 4. Inventory

- The list opens on what runs low first, then the rest by name. No Recipes row.
- An ingredient: on hand, what is held for open tickets as a second line, then Add stock, Count, Waste.
- **One count.** Relay notes the last stock entry when Count opens. If tickets or deliveries moved this
  ingredient before Save, it asks one question with the amount: "0.45 kg left for tickets while you
  counted. Did you count before or after?" Before: the movement is applied to the typed amount. After: the
  typed amount stands. Nothing else asks. "Not sure" records nothing and says to count again.
- Someone who may not correct stock keeps the count an owner or manager finalizes. An open count from an
  earlier version can still be finished or discarded.
- "Count while stock is moving" goes away; the question does its work.

## 5. First setup: four steps

| Step | Holds the server's steps | Done when |
|---|---|---|
| Connect your POS | pos_connect, pos_map, menu | all are |
| Set up your stations | stations, routing | all are |
| Add your screens and cooks | device, team | all are |
| Send a test ticket | test_ticket | it is |

Then "Next: stock" with Recipes and Opening count. The app groups what the server answers; the server's
answer stays as it is, so an older app keeps working. A step opens the first part that is not done.

## 6. Team and devices

- One screen: People, then Kitchen screens. Each has its button in words: "Invite someone", "Add a kitchen screen".
- **Add a kitchen screen:** big choices, one tap each: every station, Pass, and "More than one station".
  "Manager's device" is under More choices. The tap makes the code. Relay names the screen after the station,
  and numbers it when the name is taken ("Grill 2"). The name can be changed in the same sheet before the code is used
  only if the server allows it today; otherwise leave it.
- **Invite:** name, email, role. Roles read Cook, Pass, Manager (Cocinero, Pase, Gerente), everywhere a role is named. Support is under More.

## 7. Sign in: one box for a code

- Under Sign in: Email me a code, Forgot password?, "I have a code", Set up a restaurant.
- "I have a code" takes any code Relay gives out. It opens what the code is for: pairing pairs the device;
  an invitation asks for a password and PIN; an owner's password code asks for the new password; a
  recovery code (16 characters) asks for the email and the new password.
- Server: POST /auth/code/kind {code} answers {kind: pairing | invitation | password | recovery | unknown}. It uses up nothing,
  has the same limits against guessing as using a code, says nothing about whom the code belongs to, and never logs the code.
  A used or expired code still answers its kind, so the step it opens says what is wrong with it.
- An older server has no such answer (404): the app then asks "What is it for?" with the three choices.
- Links that already exist (/invitation and the others on the web) keep working.

## 8. Problems

- Each open problem stands on Today with its fix as the button. The row goes when it is solved.
- "Exceptions" is called Problems (Avisos stays in Spanish). The full list of open ones opens from "See all"; the solved ones under More.
- What a screen says about where to go follows the new places ("under Setup, then Menu").

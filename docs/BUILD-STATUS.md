# Build status

Persistent checklist for the NEVORA RELAY iOS-first development build. Read this first after
any interruption, check that the files it names exist, and continue from the first unfinished
step.

- **Primary copy:** the cloud session checkout, pushed to GitHub `JoseK0514/NEVORA-RELAY`
  (public, by José's instruction).
- **Branch:** `development` (default branch). Never merged to `main`, never force-pushed.
- **Master prompt:** `START-HERE-RELAY-iOS.md` and the v0.2 documents in José's handoff archive.
- **Where simulators run:** GitHub Actions macOS runners (José's instruction). José's Mac holds
  a copy of the project (see below); nothing else on it was changed.

## Done

- [x] Backend: schema and migrations, row-level security, sessions, devices, permissions.
- [x] Command kernel: atomic transaction, idempotent replay, changed-input rejection, epochs.
- [x] Inventory: ingredients, conversions, receipts, spoilage, corrections, counts, journal.
- [x] Simulated POS, adapter, authenticated ingress, inbox, leased jobs, reconciliation.
- [x] Kitchen: release, station tasks, start/ready, handoff, changes, cancel, remake.
- [x] Queries for every screen; live stream with cursors, heartbeat, reset and revocation.
- [x] Recovery: separate registry, new epoch, fencing, quarantine, recorded decisions, resume.
- [x] Contracts: OpenAPI, command catalog, 46 recorded responses shared with the iOS app.
- [x] iOS app: access, setup, station board, pass board, manager areas, inventory, recipes,
      team and devices, exceptions, audit, export, recovery screen, Simulated POS (debug only).
- [x] Acceptance A at engine and HTTP level with the exact totals.
- [x] Acceptance B at engine level (28 tests) and HTTP level (32 tests), including the
      recovery drill.
- [x] CI: backend workflow (Linux) and iOS workflow (macOS): Debug and Release build, Release
      free of developer code, unit tests on a simulator.
- [x] Scripts: `doctor`, `dev-up`, `demo`, `demo-order`, `sim`, `status`, `verify`,
      `ios-test`, `recovery-drill`, `dev-down`, `reset-dev`.
- [x] Docs: README, owner walkthrough, decisions, provider matrix, migrations, recovery runbook.

## In progress

- [x] UI tests on GitHub macOS simulators: two-simulator Acceptance A, onboarding, owner tour,
      reconnect and revocation, accessibility audit. All passed in runs 51753219612, 51770238531 and 51807181744. History:
      - Run 51635149454: simulators and test runners failed to start (no test verdicts).
      - Run 51642470237: every test ran and failed at a specific step. Causes found and fixed:
        app start under load showed "Can't reach the server" with no automatic retry (now
        retries); iPad tab bar overflowed in portrait (tabs now along the bottom); an
        identifier on a container replaced the identifiers of the buttons inside it; a dropped
        first tap; wrong element queries in the tests; the environment badge and long statuses
        were cut off at large text sizes; dark appearance was not actually applied.
      - Run 51653667587 (4f5662a): passed: first launch on both simulators, reconnect and
        revocation (iPad), owner tour (iPad and iPhone). Confirmed on screenshots: iPad tabs
        are at the bottom; dark appearance is applied. Failed: Acceptance A (the line test
        expected a held ticket on a station screen, which the server never sends; test now
        follows the server rule), onboarding (server refused the simulator's "GMT" time zone;
        fixed in the server with a test), accessibility (white-on-light-teal buttons in dark
        appearance and broken ticket numbers at large text in Orders; both fixed).
      - Run 51670448908 (2a3d0a7): passed again: first launch, reconnect, owner tour on both.
        Acceptance A reached "Second started" with every stock total exact, then failed when
        the app was reopened: the unsigned test build has no keychain, so the pairing was lost
        (builds now signed ad hoc; KeychainTests added). Onboarding stopped at "Choose the POS
        location": the app had no control for it (added, with a server route and test).
        Accessibility: contrast verdicts of the audit proved unreliable and are now recorded,
        not counted; contrast is asserted by ContrastTests.
      - Run 51682904220 (cb2b8bd): a poor run on the runner's side, so it settles little.
        Passed: first launch (iPhone), reconnect and revocation (iPad), owner tour (iPad).
        The iPad's first launch never started (three tries). Acceptance A got through the
        "Start" checkpoint (5.000 / 10) and then both simulators lost their test runner at the
        same second ("Failed to get list of active applications"): not a verdict on the app,
        and the relaunch fix is still unproven. On the iPhone three tests failed on dropped
        input: a tap on the Orders tab did nothing (owner tour, accessibility) and a typed
        password never arrived (onboarding). Accessibility on iPad: one finding,
        "Potentially inaccessible text" on Overview with no element named.
        Changes for the next run: typing and tab taps in the tests now check that they took
        effect and try again; a stage whose runner loses the app is run again (a failed check
        still fails the stage); the elapsed-time label now speaks the words it shows; the
        audit records its detailed description.
      - Next run (first compile of the review fixes): Acceptance A past the relaunch to the
        final state; onboarding past the POS location; accessibility on both devices.
- [x] Clarity pass asked for by José: overview grouped as "Right now" / "Today", stock rows
      only when something needs a look, inventory rows lead with what is available, badges
      only where attention is needed, order detail uses the kitchen's words and moves the POS
      record to the end, identical untouched portions are one row on the pass.
- [x] Review of cb2b8bd (Codex's seven findings plus a full pass of every screen): report
      given to José; he approved the priority 1 fixes. Done, not yet run on a simulator:
      - "Ready" is green again (the clarity pass had made it the same teal as "Start").
      - A recipe cannot be published until the ingredients and POS modifiers have loaded, and
        never around a modifier rule it cannot write out (it used to leave such rules out,
        which blocks tickets). Failed lookups show "Try again".
      - Only refusals that mean "someone got there first" are titled "This changed on another
        device"; "email already in use", "code expired" and the like keep a plain heading.
      - A wrong password or PIN now shows the server's message. It was dropped silently
        because it shares its status with an ended session (found while fixing the above).
      - Removing a pairing from the lock screen needs the PIN of someone who manages devices
        (`POST /auth/device/unpair`, with a server test) and revokes the device on the server,
        so it no longer stays listed as paired.
      - Kitchen board: taps are no longer dropped while another action is being sent. Work on
        different tickets is sent side by side; work on one ticket is sent in tap order, each
        with the versions the one before left (the server's version rule is unchanged).
      - Invitation: the form says kitchen and pass staff must choose a PIN. The server already
        refused them without one (`PIN_REQUIRED`, now covered by a test), so the review's
        wording "can finish an invitation without a PIN" was wrong.
- [x] Rest of the review, approved by José ("fix all of them"): Codex findings 1, 2, 4, 5, 6
      and 7, and priority 2 and 3. Business rules and server behaviour are unchanged; this is
      app-side only. Written and proofread; **not yet compiled as SwiftUI or run on a
      simulator** (that happens on the next GitHub run).
      - Codex 1: the POS location list has three states: loading, failed (with the reason and
        "Try again") and loaded. It no longer spins forever after a failure.
      - Codex 2: connecting a POS, choosing its location and importing its menu are reported
        as separate steps. If the menu fails the app says "Location chosen. Menu not
        imported." and offers only the menu again. The connect sheet closes once the
        connection exists, so "Connect" is never sent twice.
      - Codex 4: Inventory says "No stock alerts" (about ingredients only) and the filter is
        "Stock alerts"; Overview's section is "Exceptions" with "No open exceptions".
      - Codex 5: VoiceOver no longer hears `handed_off` and similar codes on the pass; the
        tests read the words on screen instead.
      - Codex 6: each success is its own event: shown as a short on-screen confirmation and
        announced, also twice in a row, and also for work finished in a sheet.
      - Codex 7: "Saved" disappears as soon as the form is edited (location settings, PIN);
        Save is off while nothing has changed.
      - Kitchen: "Start all" / "All ready" as extra buttons (each portion is still its own
        action, in order); other stations' progress per portion; times in the restaurant's
        time zone; a new ticket is felt and announced; the wait stands out after 10 and 20
        minutes.
      - Pass: ready tickets first, handed-off tickets behind "Show handed off (N)", a one-line
        summary, the reason symbol follows the ticket's state, less repetition.
      - Reasons: common reasons are one tap (remake, replacement, changed item, spoilage,
        reverse entry, remove access, disconnect POS); a reason is checked before sending.
      - Words: "started" instead of "cooking" for stations that don't cook; "Replacement"
        instead of "Run 2"; "remake" instead of "attempt"; audit log, POS events and recovery
        decisions in plain sentences; "Set up" instead of "Ready" for menu items.
      - A changed item can be decided from the order screen. PIN unlock from the keyboard.
        Starting a count opens the amount straight away. Inventory search. Orders show the
        date when it isn't today, and orders, audit log and stock history load older pages.
      - Confirmation before: removing a station, cancelling an invitation, signing out of a
        kitchen device, signing out with a half-filled restaurant form. Swipe-only actions
        have a visible menu too.
      - Priority 3: environment badge on detail screens; low-stock warning moved out of "Pack
        sizes"; the reconnect banner says when the data was last current; no empty sections in
        More; one spelling of "Canceled"; service-day hours in readable form.
      - Not built then: password recovery by email. Owners later got a recovery code.
- [x] Direction review asked for by José (Codex's competitive investigation against the
      code): delivered as a document, verdict "go on the simplified direction, not into a
      restaurant until one real POS has been observed and the kitchen screen is simpler".
      José then approved phases 0 and 1 of its plan, and later phases 2 and 3 ("Approve
      phases 2 and 3"). Phase 4 (a real POS) is not approved and needs its own approval.
      Order of work, set by José: phases 0 to 3 in the iOS app first ("lets get them done in
      iOS first, once done let me know"); tell him when they are done. He then agreed to
      build the web kitchen and pass screens during the waits for simulator runs ("Start web
      kitchen"), with iOS results always handled first.
- [x] (Done since; the notes below are from the time of writing.) Phase 0: the simulator suite fully passing, Acceptance A to its final state.
      Run 51695309418 (commit 9e9ff0a, the code before phase 1): build and unit tests passed;
      the UI job failed. Passed: reconnect (iPad), owner tour (iPad and iPhone). Failed:
      both warm-ups, Acceptance A on both devices, onboarding, accessibility on both devices.
      Read from the logs, screenshots and screen recordings of that run:
      - The GitHub machine was overloaded for its first 50 minutes (the build took 17 minutes
        and the first app launch 7). The warm-up then failed on a helper that tapped "Try
        again" after it had left the screen, and Acceptance A failed when the test runner
        could not read either app for 40 seconds. The server answered both unlocks in 0.3 s;
        nothing in its log is wrong. Not shown to be an app fault, and not ruled out either.
      - Onboarding: iOS put "Use Strong Password?" in place of the keyboard after one typed
        character, so the password never arrived and Create account stayed off.
      - Accessibility, iPhone: at larger text the Unlock button in the form sits behind the
        keyboard; the test tapped it there. The keyboard has its own Unlock button, which is
        what a person uses, and the test did not.
      - Accessibility audit: "Potentially inaccessible text" was raised without naming an
        element: 5 on the overview and 2 on the station board (iPhone), 1 on the pass board
        and 1 "inaccessible element" on the station board (iPad). Open: not yet understood.
      Changed in answer (none of it loosens a check): the helper no longer taps "Try again";
      typing into a secure field is checked by length; the unlock helper presses the keyboard's
      Unlock and requires the PIN screen to go away; password fields are marked as one-time
      codes in the UI-test build only, so iOS does not offer a password; the runner waits for
      the machine's load to come down before the first test, reruns the warm-up, reruns a
      stage when the runner could not read the app, and the summary records how many runs
      each stage took; the audit report says where an unnamed finding is.
- [x] (Done since; the notes below are from the time of writing.) Phase 1, "a kitchen a cook reads in one look". Compiled for the first time in run
      51708166107 (commit ef797cd): the build passed, all 41 unit tests passed, and the
      compiler's own list of kitchen strings is fully covered by the Spanish table. **The
      simulator run of these screens has not finished yet.**
      - Station ticket: one row for each different thing to make, with its count and one
        button. The button acts on every portion in the row, each still sent as its own
        action in order. Tapping the row opens it to act on one portion. Removed from the
        cook's view: "N of M started", the separate "Start all" / "All ready" buttons, who
        started what and when, and held lines (the pass still has them).
      - "To make": one line above the tickets that adds the same item up across every open
        ticket at this station. Read-only; tapping a total outlines its tickets.
      - A cook reports a mistake in one tap from their own station: Dropped or Made wrong
        (`kitchen.reportMistake`, allowed by `kitchen.work`, only for a portion that cook's
        station has started). The spoiled portion stays used and is recorded as waste; the
        remake uses stock when started. Permissions for `kitchen.remake` are unchanged. Two
        server tests, including "two burgers and one remake use three portions, never four".
      - Pass ticket: the first line says whether it can go; if not, which station owes what
        ("2 Burger at Assembly"). Identical portions are one row; opening it shows each
        portion's stations and Remake. Remake is one tap (Dropped, Made wrong, Guest change)
        with "Something else…" leading to the full form, so no choice was lost.
      - Spanish for the kitchen device: pairing, PIN unlock, station, pass, their sheets and
        notices (237 strings, `scripts/lib/spanish.mjs`). It follows the device language.
        `node scripts/lib/strings.mjs check` fails when a string on those screens has no
        translation; the iOS build job also checks against what the compiler extracted.
        The server now sends the facts behind a changed item so the device words it, and the
        common kitchen refusals are worded on the device. Still English in Spanish mode:
        owner and manager screens, reasons typed or picked by other people, item and station
        names (they come from the POS and from setup), the details list of a refused handoff,
        and less common server refusals. **The Spanish was written by the development team
        and has not been read by a Spanish-speaking cook.**
      - New simulator test `KitchenSpanishTests` (stage "kitchen-spanish-iphone"): the
        station in Spanish, a dropped burger reported from the cook's device, beef on hand
        checked after each step.
- [x] (Done since; the notes below are from the time of writing.) Phase 2, "an owner who understands the day in a minute". Written; server parts tested
      here; **the iOS screens have not been compiled or run on a simulator yet** (not pushed
      while run 51708166107 is in progress).
      - Server (89 tests pass, `./scripts/verify --backend-only`): undo for Start
        (`kitchen.undoStart`: 30 seconds, only by the person who tapped Start, only while no
        other station has started; stock goes back exactly and the journal keeps both
        entries); one target time per restaurant (`targetTicketMinutes`, default 10, 1 to
        120); `GET /today` with six numbers and the list behind each; `inventory.countNow`, a
        count in one step for people who may correct stock (the three-step count is
        unchanged); an ingredient reports what it used and wasted today.
        Tests: `service-pace.test.ts` (10), `today.test.ts` (8).
      - Kitchen, iOS and web: Undo beside Ready for 30 seconds after Start. The web side is
        checked end to end (stock back to 5.000 / 10 after an undo, the offer gone after 30 s).
        The iOS side has a new simulator test, `UndoStartTests`, that has not run yet.
      - Owner navigation, iOS: four tabs, Today, Kitchen, Inventory, Setup (was Overview,
        Orders, Kitchen, Inventory, More). Nothing was removed; where each screen went:
        Orders: Today → Orders. Overview: Today → "Right now, station by station". Daily
        review: Today → "Earlier days", and Setup → Records. Recipes: Inventory → Recipes.
        Everything else from More is under Setup, grouped as Menu and stations, Team and
        devices, POS and restaurant, Records.
      - Today: Orders completed, Average time, Late orders, Remakes, Running low, Wasted.
        Each opens its list. No charts, no percentages. Rows for "N orders need a decision",
        "POS not connected", "N problems to review", unfinished setup and recovery appear
        only while they apply. The lists are read from the same answer as the numbers.
      - Ingredient: the three figures, then Add stock, Count, Waste, then "Used today ·
        Wasted today", then Details (warning level, the count that keeps later deliveries,
        reserved for tickets, history, past counts, pack sizes, recipes). Count is one step
        for someone who may correct stock; otherwise it starts the three-step count as before.
      - Restaurant settings (was "Location settings"): target time per order.
      - Simulator tests updated to the new places, with every earlier check kept: the owner
        tour now also compares each Today number with the server, opens each list, and does a
        one-step count after the count-with-a-delivery; the accessibility audit also covers
        Today, one of its lists and the ingredient's Details.
      - Not done in phase 2: the web owner screens (not approved). Owner screens are English
        only, as before.
- [x] (Done since; the notes below are from the time of writing.) Phase 3, "setup in two parts". Written; server parts tested here; **the iOS screens
      have not been compiled or run on a simulator yet**.
      - Server (97 tests pass): the setup checklist is two parts, "The kitchen is live"
        (restaurant, POS, POS location, menu, stations, routing, a kitchen screen, staff, a
        first ticket) and "Every ingredient accounted for" (recipes for the best sellers, the
        opening count), with `kitchenLive` and `coverage` ("N of M items track stock"). Menu
        items keep the category their POS files them under (migration 008); the Simulated POS
        sends Mains, Sides, Drinks and one item with none. `config.routeCategory` sends a
        whole category to its stations in one step. `inventory.countMany` counts a list of
        ingredients in one step, all applied or none. Tests: `setup.test.ts` (6) and the
        setup walk in `acceptance-b.http.test.ts`.
      - iOS, new screens: Stations offers Grill, Fryer, Prep and Pickup ready-made (rename
        and + as before). "Send the menu to stations" lists the POS categories; one sheet
        sends a category to its stations; "One item at a time" is the old routing screen.
        "Send a test ticket" waits for the first ticket; in the debug build a button sends one
        from the Simulated POS, in any other build the owner rings one up on the POS.
        "Recipes for your best sellers" lists the menu, items without a recipe first; tapping
        one writes its recipe and links it. In the recipe editor, "Not in the list? Create it"
        makes the ingredient with its unit on the spot. "Opening count" is one list of every
        ingredient with one Save. Today shows "N of M items track stock" while some of the
        menu has no recipe.
      - The old steps "Add ingredients" and "Map menu items" are gone from the checklist;
        their screens are still there (Inventory → +, Setup → Menu and routing).
      - Simulator test `OnboardingTests` rewritten for the new order, with the same checks
        (progress kept across a restart, invitation, pairing, wrong PIN) and new ones: every
        item routed where its category was sent, exactly one test ticket and the kitchen part
        done, the recipe linked without changing routing, a new ingredient at 0 until
        counted, 5.000 after the opening count, and the cook seeing the test ticket.
- [x] (Done since; the notes below are from the time of writing.) Demo restaurant (decision 8, approved: a sample restaurant with sample orders, for
      sales and staff training). Server tested here (9 tests); **the iOS screens have not been
      compiled or run yet**; web screens not started.
      - It is a restaurant of its own, one per person, so nothing done in it can reach a real
        restaurant's stock, tickets or records (migration 009 also stops the sample feed being
        attached to a real restaurant, and a real POS to a demo). It has no sign-in, PIN or
        password of its own. It is made through the same commands an owner's setup uses.
      - iOS: "Try the demo restaurant" on the first screen of a new account and in Setup; "Send
        a sample order" on Today, Kitchen and Setup; "Start the demo over"; and a way to go to
        or create a real restaurant. The setup checklist, POS rows and Simulated POS are hidden
        there. Simulator test: `DemoRestaurantTests`.
- [x] Simulator run 51708166107 (`ef797cd`) read. Failures and what was done:
      - The PIN screen's Unlock button above the keyboard did not send anything when tapped, in
        six stages. The app now has one Unlock button, in the screen itself, and the tests
        check that the keyboard does not cover it. To be confirmed by the next run.
      - The "New station" prompt's text field could not be found by its identifier (iOS drops
        it on prompts); the test finds it by the prompt instead.
      - "Potentially inaccessible text" on the owner's first screen: that screen has since been
        replaced by Today, so it needs the next run.
      - Found while reading it: "Reconnecting…" flashed on every sign-in and pushed the page
        down. The notice now appears only after two seconds without a connection.
- [x] Logo. José supplied the official logo (25 Dec). It is pixel-for-pixel the image the iOS
      app icon already used, so the icon is unchanged. Added: `docs/brand/relay-logo-1024.png`
      (his file) and `relay-logo.svg` (redrawn; differs from his file only at the rounded
      corners' edge pixels), the web tab icon and home-screen icon, the mark on the web
      sign-in screens (was a flame), and the mark on the iOS sign-in screen (`RelayMark`,
      **not compiled yet**).
- [x] (Done since, owner screens included; the notes below are from the time of writing.) Web version, `web/` (see `web/README.md`). Approved so far: the kitchen and pass
      screens only, built while simulator runs are in progress. Not approved or started:
      owner and manager screens, hosting, deployment, hardened browser sign-in.
      - Done and checked in this container: pairing, PIN unlock, station ticket, pass
        ticket, mistakes and remakes, hand off, live updates, catching up after an outage,
        English and Spanish from the same table as iOS, light and dark.
      - Checks: type check; 35 unit tests (`npm test`); one end-to-end run in Chromium against
        the real server and PostgreSQL (`npm run e2e`), 47 checks, including the stock numbers
        of Acceptance A's core (two burgers, one dropped and remade: beef 5.000 → 4.700 →
        4.550, three portions, never four) and, on every screen, button sizes of at least 44
        by 44 and WCAG AA text contrast measured from the rendered page.
      - Design: José found the first version's icons and components sloppy. Redone to the
        iPad app's standard: one solid icon family (Phosphor, MIT), layered shadows, tinted
        quiet buttons, count tiles, PIN dots, frosted bars. José's instruction for web work:
        use the design critique skill, and do not use the stop-slop skill.
      - Not done: Safari and Firefox are untested; no test on a real tablet; no CI run yet
        (`.github/workflows/web.yml` is written and has not run); Rams did not check this code.
- [x] Web, later stage (approved since the entry above): every owner and manager screen, the
      demo restaurant, and a polish pass by three UI engineers (waiting, loading and
      confirmation states, nothing cut off, nothing jumping). Hosting, deployment and hardened
      browser sign-in are still not approved. Checked in Chromium only.
- [x] Kilograms and pounds: every amount can be entered in kg, g, lb or oz where the ingredient is
      weighed; the server converts, to six decimals (2 lb = 0.907185 kg). The unit is one tap beside the
      amount. The lb step passed on the iPhone simulator; on the iPad see the run below.
- [x] Bug hunt by a separate reviewer: 25 findings, 22 proved with failing tests. All 25 have a
      fix, and the tests are now part of the normal suites. The rules that changed are in
      `docs/architecture/decisions.md`. The ones that mattered most:
      - A POS change while a replacement was open cooked the whole order again (now 3, never 4).
      - Tickets with work in them could drop off the board after 150 recent orders.
      - Items held at the POS and released after a handoff never reached the kitchen.
      - A count between Start and Undo gave the stock back twice.
      - Passwords could be guessed without limit through an invitation, and a PIN could be
        changed from a shared kitchen screen.
      - Connecting the same POS again doubled the menu (tested with the Simulated POS only).
- [x] Simulator run 51741524858 (`09a5143`) read. Passed: Acceptance A on both devices,
      onboarding, demo restaurant, Undo Start, Spanish, owner tour on iPhone, reconnect, and
      accessibility on iPad. Failed:
      - Owner tour on iPad: a real fault. The stock sheet dropped as the keyboard left and the
        tap on lb was lost. Stock and ingredient sheets are now full height and stay put.
      - Accessibility on iPhone: the test typed before the field had the cursor. It now waits.
      - Build job: the app compiled; the job stopped because "Unit", read out by VoiceOver, had
        no Spanish. Added. The local check had skipped that kind of string and now covers it
        (290 literals, was 129). The core tests' failures did not stop the job either (a missing
        `pipefail`, and fixtures not found through the package's links); both fixed.
- [x] Simulator run 51753219612 (`1e1cdd5`): every job passed on iPhone and iPad. The iPad
      reconnect test needed its second try (the simulator hung when the keyboard opened).
      Run 51750960640 before it failed once: the test ran across 4:00 in New York, when the
      restaurant's day ends. Test runs now keep that hour away from the present.
- [x] iPhone: the "Development" badge cut off long titles; it now reads "Dev" there.
- [x] Certification at `0fbb83b` by the connecting engineer: certified with exceptions. Fixed since:
      - The web release build contained the Simulated POS screen (hidden, not reachable without the
        server's development controls). It is now left out, with the source maps, and
        `web/e2e/release.mjs` checks it on every run.
      - The iOS check for developer text in the release app could not be shown to work. It must now
        find the text in the Debug app first.
      - No test said that Ready before Start is refused. One does now.
- [x] Simulator run 51807181744 (`487568c`): every job passed, every test on its first try. The runs
      before it, and the slow PIN unlock, are in `docs/test-report.md`.
- [x] Certificate completed for `487568c`: certified with exceptions, none in the app. All five are
      changed since: the kitchen browser run also uses the release build, a crash or a failed check
      is never run again, slow unlocks are reported, the unlock helper looks once, documents fixed.
- [x] Gap review and user experience review (both report only). One list: `docs/review-list.md`.
- [x] José approved items 1 to 13 of that list on December 25, 2026 (14 to 18 are not approved). His
      two rules: tickets stay visible on a quiet kitchen screen and acting takes a PIN; only a manager
      or an owner closes an old ticket, and says whether it was cooked.
- [x] Web: a row that slides to a new place takes no taps while it moves, and that ended only when
      the browser finished the movement. In one web check the row stayed dead. It now ends on time
      by itself, and so does the picture of a closed sheet. A browser check covers both.
- [x] Simulator run 51822302095 (`ead97c5`): everything passed except the owner tour on iPhone, on a
      runner with a load near 250. Details in `docs/test-report.md`.
- [x] The 13 items: server, iPhone, iPad and web, joined on the branch `thirteen-join`.
      `docs/architecture/thirteen-improvements.md` says how each works.
- [x] Reviews of that work: two of the server and one each of the web owner and web kitchen screens.
      What they found in the server, iOS and the web owner screens is fixed. The ones that mattered most:
      - Two quick taps on Hand off handed the order off and took it back. A button that takes another's
        place now takes no tap for 0.7 seconds.
      - After a PIN and a failed answer, a step could be recorded for somebody the screen did not name.
      - A remake or an order changed at the POS could go to the menu's station of today instead of the
        one the food was sent to, and a weighed portion could be cut again.
- [x] The same review's fixes on the web kitchen screens.
- [x] Simulator run 51827069950 (`315b261`, first join): everything passed on iPhone and iPad except the
      owner tour, whose test stayed on the export screen. Corrected in the test.
- [x] Simulator run on the join with every fix (51854043235, `1c0b62c`), then on `development`
      (51859030713, `1cc5a92`): every part passed.
- [x] Certificate for the 13 items at `1c00ef0`, by a separate reviewer: certified with exceptions.
      Changed since, each with a test unless noted:
      - A manager of one location could set the PIN of a cook who also works at another.
      - A double tap on Report a mistake could choose the first answer in the sheet that opened.
      - A button that waits out a double tap stayed dead if the device's clock was set back (no test).
      - A password code still worked after its person had chosen a new password themselves.
      - Two PINs at the same moment left two people signed in on one shared screen.
      - iOS said that an undecided modifier stops a ticket. It does not; the text says so now. The web's
        text was corrected the same way. This is one sentence of item 14, which is otherwise not built.
- [x] The same reviewer looked at those changes at `6bb0aeb`: certified, the iOS part on the condition that its
      simulator run passes. Three small things changed after that: a slower second tap and a second Enter no
      longer choose an answer either, and the apps say why a PIN can't be set. Known and left as they are:
      - Somebody with full team access at one location sets the PIN of a manager there. If the owner later
        invites that manager to a second location, that PIN opens the screens there too, until it is changed.
      - Several programs started at once in a brand-new folder can fail to create the database (tooling only).
- [ ] Set the app up on José's Mac. Done with his go: a clone of `1cc5a92` in
      `~/Documents/Codex/NEVORA-RELAY`, packages installed inside it, the local stack running.
      Not done: he stopped the first build (Xcode 27.2), and no simulator was made.
- [x] R00 to R20 marked item by item: `requirements-r00-r20.md`.
- [x] `./scripts/demo` builds and opens the app on two simulators and `doctor` checks simulators and space:
      run 51862323827, on a clean GitHub Mac. A second start used the same two simulators and kept the data.
      `verify` runs the UI tests and fails when a part cannot run: its parts run in the workflow, the whole
      command in one go has not been run on a Mac.
- [x] A way back for an owner who forgot the password: a recovery code (José chose it over email), on the
      server, web and iOS. In `development` since `6788aad`. A separate review found nine problems, all
      fixed and confirmed, and three smaller ones in those fixes, fixed too. The UI test on a simulator passed (51879454866), and so did the
      complete run on `development` (51886115547).
- [x] `docs/test-report.md`: brought up to date with run 51886115547.
- Do not push while an iOS run is in progress: a push cancels it.

- [ ] The improvement cycle on branch `relay-readiness`: iPhone and iPad ready for the review by Codex. State,
      checks and trackers: `docs/review/README.md`. The web follows.

## Not started / outside this build

- Physical device run, hosted environment, real POS provider, external identity, TestFlight.
  All need separate approval.
- Rams design review: the account has no reviews left, so it could not run. One attempt was
  made and refused. None of the review fixes above were checked by Rams.
- Password recovery by email: built on `relay-readiness`, where messages reach a local test mailbox only. It needs
  a real email provider.

## Exact next command

```bash
gh run list --limit 5
```

Then, for the newest iOS run: `gh run view <id> --log-failed` and
`gh run download <id> -p 'ios-ui-evidence-*'` to read failures and screenshots.

## Evidence

- Backend: `./scripts/verify --backend-only` output; GitHub Actions "Backend" workflow.
- iOS: GitHub Actions "iOS" workflow; artifacts `ios-ui-evidence-*` (screenshots, recordings,
  per-test logs, `summary.json`, observed totals, stack logs).

## Rules that stay in force

- Synthetic data only; no secrets in Git; `.local/` and `.env*` ignored.
- No merge to `main`, no force-push, no deploy, no paid services, no real POS, no real messages,
  no TestFlight or App Store.
- Never weaken a test to make it pass. Report partial work as partial.
- Do not push while an iOS run is in progress unless a rerun is wanted: a new push cancels it.

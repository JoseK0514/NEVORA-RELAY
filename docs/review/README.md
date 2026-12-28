**Newest version** · [The simpler app: what changed, checks and what is open](relay-simpler.md), on the branch `relay-simple`

**Certified release** · [After Build 3: what changed, checks and what is open](relay-after-build-3.md)

**Build 1 to Build 3** · [Release record, verification and decisions](relay-release-handoff.md) · [Review checklist](../apple/review-notes.md) · [Acceptance hosting](relay-hosting.md)

The following review is the historical baseline at `f496214`. The release record supersedes its open items.

# Return record: the improvement cycle

**State: iPhone and iPad are READY FOR CODEX RAMS at `f496214`.** It answers the thirteen reviews of the user experience:
`ux-reviews.csv`. Rams has not looked at this version; Codex runs it. Later commits on the branch change documents only.

**The web follows on its own branch, `relay-web-kitchen`,** so that the version Codex reviews does not change. It is level with
the iPhone and iPad app now: the cook's ticket, a late change, allergy words, the replacement after hand off, the demo and the
opening count. `web-catch-up.csv` lists each point with its evidence. In Chromium, on a local server with made-up data, every web
check passed: 179 unit tests and 14 browser runs. The tables below are about the iPhone and iPad candidate.

## Source

| | |
| --- | --- |
| Base | `001fcc0` on `development` |
| Candidate | `f4962149002cc38ddce005cdc960af3f68a81995` on branch `relay-readiness` |
| Changes | Since the last review: `git diff --stat 802d112 f496214`. Since `2abdd1c`, the version before this round: `git diff --stat 2abdd1c f496214`. Since the base: `git diff --stat 001fcc0 f496214` |
| Touched | server, four database steps (014 to 017), contracts, iPhone and iPad app, web, legal texts, release check, documents |
| Not touched | `main`, `development`, anything hosted, any paid service, any Apple account |

## The trackers

| File | What |
| --- | --- |
| `codex-review-802d112.csv` | The 14 findings of Codex's review of `802d112`: what was done and what proves it |
| `ux-reviews.csv` | What the thirteen reviews of the user experience asked for: eight corrected, what was no fault, what is kept apart and what is still open |
| `web-catch-up.csv` | What the web still lacked beside the iPhone and iPad app, and what proves that it is there now |
| `04-rams-findings.csv` | Each of the 56 flags: fixed, already right, duplicate or not applicable, with why and the test |
| `05-authentication.csv` | The eleven ways in and out: who, which device, evidence on iPhone, iPad, web and server, what failure looks like, status |
| `workflow-findings.csv` | W01 to W10 |
| `screens/` | `before-after-ticket-*`: Codex's captures of `802d112` beside the same ticket drawn from `2abdd1c`, at three large text sizes. `before-after-gray`, `late-allergy-iphone`, `late-allergy-ipad` and `sheets-before-after` are of this round. The rest are pictures from the simulators, with made-up data. All of them, and the recordings, are in the runs named below for 30 days |
| `gaps-and-others.csv` | The gaps, and what else was found on the way |
| `flags-ios-flow.csv`, `flags-ios-account.csv`, `web.csv` | The engineers' own tables, from which the four above are made |

The trackers from before this round name the runs that proved them then. The same tests passed again in the runs under Checks.

In `05-authentication.csv`, **Pass** means that the whole way was walked on the simulator against the real local
server. **Blocked** means that it works there, but something outside this build is missing before it can be called
done: a mail service for A02, A03, A04 and A06 (messages reach a local test mailbox only), and a real iPhone for A08
(Face ID was replaced by a stand-in). None is green because a screen exists.

## What a person notices

| Before | Now |
| --- | --- |
| Password or, for owners, a recovery code | Also a code by email, for signing in and for a new password; Face ID to open the app; a list of sign-ins that can be ended; a device that is remembered |
| An account could not be deleted | My account deletes it, after a choice for each restaurant: hand it over or close it |
| A cook's Start and Ready beside a short dish and under a long one | Always under the dish, as wide as the ticket, and still from Start to done. The dish is larger, and Undo is away from Ready. José chose this from a drawing |
| Kitchen and pass in Spanish; owner and manager screens in English | Every screen in both, except the development-only Simulated POS |
| No legal texts | Privacy, terms and support in both languages, as a book from below. Drafts, not shown in a release |
| At the largest text sizes, portions had no number, and Ready and Undo broke in two | Every portion has its number and its own button; no word is broken |
| The change record kept the name of somebody who deleted their account | It says "Deleted account", as José decided |
| A removed manager could still use an invitation they had made earlier | What somebody opened ends with them |
| An allergy that came after Start was not on the cook's ticket | It is there in red, in the totals and at the pass too; a dish made before it says so |
| After hand off, the button for a replacement always failed | It opens the replacement, and sending it answers the change |
| Quiet words were a pale gray | One darker gray in the whole app, chosen by José |

## Checks

The app's code (`ios/`) is the same at `e4ae131` and at `f496214`.

| What | Result | Commit |
| --- | --- | --- |
| Server, real PostgreSQL | 227 of 227 passed | `f496214` |
| Web, unit | 174 of 174 passed | `f496214` |
| Web, browser runs | Kitchen 154, owner's day 254, Spanish 11 and the release check 16: all passed in Chromium. The other browser runs were last done on `2abdd1c` | `f496214` |
| Mac build, Acceptance and Release check, the demo on iPhone and iPad | Passed: run 52052145608 | `e4ae131` |
| Unit tests on a Mac | 179 of 179 passed, and the 10 that draw the large text again in Spanish: run 52052145608 | `e4ae131` |
| Simulators: a late change, the replacement after hand off and two owner sheets, iPhone and iPad, English and Spanish | Passed: run 52052158513 | `e4ae131` |
| Simulators: account | Every test passed: run 52048598287. The run before it was cut off by the time for one run, so the ten tests now run in two parts | `6354676` |
| Simulators: phone (setting up, demo, recovery code, the owner's day) | Passed: run 52048077912 | `f866271` |
| Simulators: acceptance on iPhone and iPad at once, accessibility on both | Passed: run 52042307566 | `2b26f1f` |
| Simulators: kitchen | Passed, except the first version of the test of a late change: run 52042307566. That test had not given its person the permission to send a replacement; it was corrected and passed in run 52052158513 | `2b26f1f` |
| Simulators: owner on iPhone and iPad, and in Spanish | Passed, except that same first version: run 52038627181 | `0d5293e` |

What changed in the app after the older of these runs: `2b26f1f`, large text of allergy words and decision buttons; `f866271`
and `1dbb381`, the quiet colour on empty screens, two values and the rows with a menu, and our own words when a search finds
nothing; `e4ae131`, shorter words on the pass's sheets. Kitchen, acceptance, accessibility and owner are running again on
`e4ae131`: runs 52055945630 and 52055956793. Their results are not in yet.

An independent reviewer looked at earlier versions, up to `3a6ba1e`. Nobody but their author has read the code of this round.

## Not verified

- Physical iPhone or iPad, a real tablet in a kitchen, Android, Safari on a Mac, VoiceOver used by a person.
- The zero-training trial with people. Walkthroughs by engineers are not that trial.
- Spanish read by a cook or a manager.
- The hint of R008a and the colour of R021a: read in the code, no test looks at them.
- One long dish name with Undo beside it, on a phone: the layout for it is built, no test shows it.
- Real email, a hosted server, load, a real POS, TestFlight, Xcode 27.

## Known and left as they are

- On an iPhone the title of some owner sheets is cut, mostly in Spanish (U12).
- At very large text sizes a cook's ticket has empty space under its buttons (U13).
- Someone at the pass sees Open replacement only with the permission to send one, which an owner gives. Without it: Acknowledge.
- Two people with the same name and the same work look alike on the unlock screen.
- The setup checklist writes the start of the day as 21:00; other screens write 9:00 PM.
- The arrow that opens a dish stands beside the widest line under it, so it is not in one column from ticket to ticket.
- Tickets are taller than before, so a phone shows fewer of them at once.

## Putting it into use

1. Back up. Apply 014, 015, 016 and 017. The server of `001fcc0` keeps working on that database.
2. Set the new optional settings: `RELAY_TRUSTED_DEVICE_DAYS` (30 when absent). `RELAY_MAIL_PORT` is for development only.
3. Start the new server. Without a mail service, `GET /meta` says that email is not available and the apps do not offer codes.
4. Release the web app, then the iPhone and iPad app. The answers of the server only gained fields, so an app from before keeps working.

**Going back:** return to the earlier server and web; leave the database as it is (`docs/migrations.md`). Accounts deleted
in between stay deleted, and their names stay out of the change record.

## Who has to do what

| Who | What |
| --- | --- |
| Codex | Rams. Hosting, database, mail service behind `Mailer`, public addresses, the proxy to trust, retention jobs. Details: `docs/apple/README.md`, `docs/apple/legal-decisions.md` |
| José | The list in `docs/apple/README.md` under Decisions, and the open parts of the legal texts |

## Left out on purpose

Duplicate a recipe, deliveries with many items, sold-out warning, quantity mistakes per group, waste costs, choosing a POS,
an offline hub, suppliers, accounting, payroll, more POS adapters, coursing, printers, batch recipes. The brief keeps them for later.

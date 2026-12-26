# Return record: the improvement cycle

**State: not ready yet.** This becomes READY FOR CODEX RAMS when every line under "Checks" names a run of the
candidate commit. Rams has not looked at any of this; Codex runs it.

## Source

| | |
| --- | --- |
| Base | `001fcc0` on `development` |
| Candidate | branch `relay-readiness`; the exact commit is written here at the end |
| Changes | `git diff 001fcc0 CANDIDATE` |
| Touched | server, three database steps (014, 015, 016), contracts, iPhone and iPad app, web, legal texts, release check, documents |
| Not touched | `main`, `development`, anything hosted, any paid service, any Apple account |

## The trackers

| File | What |
| --- | --- |
| `04-rams-findings.csv` | Each of the 56 flags: fixed, already right, duplicate or not applicable, with why and the test |
| `05-authentication.csv` | The eleven ways in and out: who, which device, evidence on iPhone, iPad, web and server, what failure looks like, status |
| `workflow-findings.csv` | W01 to W10 |
| `gaps-and-others.csv` | The gaps, and what else was found on the way |
| `flags-ios-flow.csv`, `flags-ios-account.csv`, `web.csv` | The engineers' own tables, from which the four above are made |

## What a person notices

| Before | Now |
| --- | --- |
| Password or, for owners, a recovery code | Also a code by email, for signing in and for a new password; Face ID to open the app; a list of sign-ins that can be ended; a device that is remembered |
| An account could not be deleted | My account deletes it, after a choice for each restaurant: hand it over or close it |
| Kitchen and pass in Spanish; owner and manager screens in English | Every screen in both, except the development-only Simulated POS |
| No legal texts | Privacy, terms and support in both languages, as a book from below. Drafts, not shown in a release |
| A removed manager could still use an invitation they had made earlier | What somebody opened ends with them |

## Checks

| What | Result | Commit |
| --- | --- | --- |
| Server, real PostgreSQL | 219 of 219 passed | `7277b6a`; `backend/` is the same in the candidate |
| Server of `001fcc0` on the new database | 186 of 186 passed | database steps of `b606142` |
| Web, unit | 174 of 174 passed | `05e1417`; `web/` is the same in the candidate |
| Web, browser runs | 1,193 of 1,193 checks passed in Chromium, the release check and the kitchen on both builds included | `7277b6a`; `web/` and `backend/` are the same in the candidate |
| Mac build, unit tests, Acceptance and Release check | Passed, 162 of 162 unit tests: run 51977007636 | `802d112` |
| Simulators: every group that shows the kitchen's screens (kitchen, acceptance on iPhone and iPad at once, accessibility) | waiting: run 51976190821 | `802d112` |
| Simulators: account, owner, and setting up a restaurant with the owner's day | Passed: run 51961427462, except the station on a bad connection, corrected in `78ef914` and now in the kitchen group | `7277b6a`; the app changed after it only in the kitchen's screens, in the button they share and in how a row of several is sent |
| Simulators: every group on the candidate itself | Not yet. It runs while Codex reviews | |
| Independent review | Ten findings at `349639c`, none that blocks, answered in `e53fe6c`. A second look found ways round two of them and a clash between pairing and deleting, answered in `4656a7e`. A third look at `3a6ba1e` confirmed all of them and found that a pushed database step had been edited; `b606142` puts it back and adds step 016. The upgrade was tried here; the reviewer has not looked at `b606142` | |

## Not verified

- Physical iPhone or iPad, a real tablet in a kitchen, Android, Safari on a Mac, VoiceOver used by a person.
- The zero-training trial with people. Walkthroughs by engineers are not that trial.
- Spanish read by a cook or a manager.
- Real email, a hosted server, load, a real POS, TestFlight, Xcode 27.

## Putting it into use

1. Back up. Apply 014, 015 and 016. The server of `001fcc0` keeps working on that database.
2. Set the new optional settings: `RELAY_TRUSTED_DEVICE_DAYS` (30 when absent). `RELAY_MAIL_PORT` is for development only.
3. Start the new server. Without a mail service, `GET /meta` says that email is not available and the apps do not offer codes.
4. Release the web app, then the iPhone and iPad app. The answers of the server only gained fields, so an app from before keeps working.

**Going back:** return to the earlier server and web; leave the database as it is (`docs/migrations.md`). Accounts deleted
in between stay deleted.

## Who has to do what

| Who | What |
| --- | --- |
| Codex | Rams. Hosting, database, mail service behind `Mailer`, public addresses, the proxy to trust, retention jobs. Details: `docs/apple/README.md`, `docs/apple/legal-decisions.md` |
| José | The list in `docs/apple/README.md` under Decisions, and the open parts of the legal texts |

## Left out on purpose

Duplicate a recipe, deliveries with many items, sold-out warning, quantity mistakes per group, waste costs, choosing a POS,
an offline hub, suppliers, accounting, payroll, more POS adapters, coursing, printers, batch recipes. The brief keeps them for later.

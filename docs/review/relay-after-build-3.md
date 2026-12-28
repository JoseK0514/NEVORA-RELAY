# Release record: Relay after Build 3

**28 December 2026 · READY FOR CODEX RAMS at `b234dac`.** Every screen shown here holds made-up data. Nothing was uploaded to
Apple, deployed or merged to `main`.

| | |
| --- | --- |
| Base | `e486802` on `development`, Build 3 |
| Candidate | `b234dac0216e783490a4edd28c9fe967e07e3ca8`, branch `relay-smooth` |
| Changes | `git diff --stat e486802 b234dac`: 109 files |
| Touched | iPhone and iPad app, web, seven server files (names and words of the practice kitchen and its POS), tests, review notes |
| After it | This record, its two pictures and one test that takes two more. No code of the app, the web or the server |

## What José asked for

| Asked | Now | What proves it |
| --- | --- | --- |
| Build 3's blocker: **Pair this device** did not open | Each link on the sign-in page opens on the first tap. A tap beside a field still closes the keyboard. The wait in `TestSupport.swift` is as long as it was | Kitchen: the seven tests that stopped there in run 114 pass. `testEverySignInLinkOpensOnTheFirstTap`, with and without the keyboard |
| Burger buns jumped | A page opens with its name and shape in place, and its rows stay where they are when the answer arrives | `testAPageOpensCompleteAndNothingMoves`; pictures `after-build-3-1.png` |
| Recipes opened without a clean transition | A recipe slides in like the other pages, with its content | The same test |
| No space between Save and Saved, with a line between them | The word stands under the button, with space and without a line, in settings, My PIN and password | Read in the code. The tests see that it appears. **Nobody has looked at it on an iPhone yet:** the account test now takes both pictures |
| The word demo everywhere | Practice kitchen, Practice POS, ordinary names on tickets. The label and the notice are gone. The Simulated POS page keeps its words; only development builds have it | A search of the app's source; the web check reads the practice screens in both languages; `after-build-3-2.png` |
| Easier without training | Shorter words, a reason where a button waits, the next step in words | Two readers as a first-time owner; no trial with people |

## Checks on `b234dac`

| What | Result |
| --- | --- |
| iPhone and iPad, all seven jobs | Passed: [run 52237349831](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52237349831). Build and unit tests, acceptance on both at once, kitchen, account, phone, owner (iPhone, iPad, Spanish), accessibility at large text in dark appearance |
| Server, real PostgreSQL | 243 of 243 passed, on the cloud machine |
| Web, unit | 185 of 185 passed |
| Web, WebKit and Firefox | Passed, short runs: [run 52237352429](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52237352429) |
| Web, Chromium, on the cloud machine | All 14 runs passed: kitchen and its release build 154 each, owner's day 289, stock 160, feedback 140, states 97, practice kitchen 64, account 52, joined 48, legal 48, layout 43, late change 34, Spanish 11, smoke 7 |

## Reviews

- A bug hunt across the app and an independent check of the web. Each finding was checked in the code first. Fixed among others:
  a recipe edit that undid the one before it, a form that stayed open and empty after a restaurant was made, a page that never
  showed the POS locations when their answer came early.
- Rams, rules, two rounds on the 32 changed files: 21 calls, 49 findings, one of them true and minor. The reviewers' own reading
  found the rest: four in the first round, and those fixed in `b234dac`.
- Nobody but their author has read the code of `b234dac` itself.

## Known and left

- Only names tell practice data from live data now: practice kitchen, Practice POS. That follows from taking the labels out.
- The legal pages still speak of the test. José approved their words, so changing them needs José.
- Connect POS says that it connects Relay's practice POS. It is true, and an owner would otherwise expect their own.
- When two managers edit one recipe at the same moment, the server does not stop the second.
- On the ingredient page two thin lines start further in than the others. Corrected in the simpler app.
- The hosted trial server stays at `b8aa58a` and ends on 30 December at 11:20 a.m. Puerto Rico time. This release's server words are not on it.

## Not verified

A real iPhone or iPad (gestures, Face ID, VoiceOver, cellular), Safari on a Mac, TestFlight, real email, a real POS, load, Spanish
read by a cook, and a trial with people who never saw the app. The 140 advisory observations of Build 2's accessibility audits
are not sorted.

## Before TestFlight

Build 3 stays out of TestFlight. This version needs a new signed build with a higher number, José's approval to upload it, and a
second approval before testers get it.

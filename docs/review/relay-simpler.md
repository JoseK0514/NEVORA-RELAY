# Record: the simpler Relay

**28 December 2026 · Built. Every check below passed.** Every screen shown here holds made-up data. Nothing was uploaded to Apple, deployed or
merged to `main`.

| | |
| --- | --- |
| Base | `e90bde6` on `development`, the certified release after Build 3 |
| Candidate | `7f13166309b32182a779d94c158140d893069efb`, built on `relay-simple`, added to `development` on 28 December with José's approval |
| What each screen becomes | [The simplified app](../design/simplified-app.md) |

## What José approved, and what it is now

| Approved | Now |
| --- | --- |
| Setup with five rows | Menu, Team and devices, Restaurant, My account, More |
| Today | What needs you with its fix, four numbers, arrows for the day before and after |
| One Menu screen | Dishes by category with their stations and recipes. It takes the place of three screens |
| One stock count | One question, and only if stock moved while you counted |
| First setup | Four steps |
| A kitchen screen | One tap for the station makes the code |
| Roles | Cook, Pass, Manager |
| Problems | On Today, with the button that fixes them |
| A code | One box takes any code from Relay |

Left alone: the cook's and the pass's screens, the PIN before someone acts on a shared screen, allergy warnings, the choice
when an order changes after cooking started, and the question before something is deleted or closed.

## Checks

iPhone and iPad ran on GitHub's Macs. After the first full pass only the sign-in page changed, so only its group ran again.

| What | Version | Result |
| --- | --- | --- |
| Build and unit tests, kitchen, phone, accessibility, two devices at once | `1fdf67e` | Passed: [run 52272680872](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52272680872) |
| Owner, iPhone (English and Spanish) and iPad | `b305191`, the same app | Passed: [run 52276244974](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52276244974) |
| Account and sign-in | `7f13166` | Passed, 22 tests: [run 52289505873](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52289505873) |
| Web: types, 244 unit tests, WebKit and Firefox | `7f13166` | Passed: [run 52289509392](https://github.com/JoseK0514/NEVORA-RELAY/actions/runs/52289509392) |
| Web in Chromium: account, joined, Spanish, layout | `7f13166` | Passed: 52, 49, 11 and 43 checks |
| Web in Chromium: the other runs | `186c528` or earlier | Passed. Of the web, only the order of two links changed after it |
| Core tests of the app on Linux | `1fdf67e` | Passed |
| Spanish strings, all 1602 translated | `7f13166` | Passed |

The run 52272680872 shows a failure: its account group stopped at the new check for "I have a code". `7f13166` corrects the page.

Pictures: `screens/simple-1-iphone.png`, `simple-2-iphone.png`, `simple-3-ipad.png`, `simple-4-saved.png`, `simple-5-sign-in.png`, `simple-6-small-iphone.png`.

## Found in the first full round and fixed

- "I have a code" lay half under the bottom edge of the iPhone, on the home bar, which took the tap. The page
  starts higher now, and that row comes before "Set up a restaurant", as designed.
- The ingredient page kept an empty row when the server did not answer in time.
- Two large-text tests, one accessibility test, one page test and one server test were wrong about the page or the time of day.
  Each was corrected and still checks the same thing.

## Known and left

- At the largest text sizes, the second line of a description in Setup starts under the icon, not beside it. It can be read.
- Nobody but their author has read the last fixes, after `798b948`.
- What the [release's record](relay-after-build-3.md) lists as known and left still holds.

## Before it goes live

- The server needs this version too: it answers what a code is for (`POST /api/v1/auth/code/kind`). With an older server the app
  asks the person instead. José has not approved a deploy.
- A new signed build with a higher number, José's approval to upload it, and a second approval before testers get it.

## Not verified

A real iPhone or iPad, Safari on a Mac, TestFlight, real email, a real POS, load, Spanish read by a cook, and a trial with people
who never saw the app.

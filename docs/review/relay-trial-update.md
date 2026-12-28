# Trial server: update to the simpler app

**28 December 2026 · Prepared and rehearsed. Not live; it waits for José's approval.**

| | |
| --- | --- |
| Service | `relay-acceptance-api` on Render, the one that exists. No new service, plan or setting |
| Runs now | `b8aa58a78212792cf0ab44786bf30ec49e0870a9` |
| Update | `9a677bbb53098e12cb97f7e21a12b8c2000991e2` on `development` |
| Database | No change. 17 migrations before and after |
| Ends | 30 December 2026, 15:20 UTC, as before. The update does not extend it |

## What changes on the server

- `POST /api/v1/auth/code/kind` says what a code is for: a kitchen screen, joining the team, a new password or recovery. A wrong
  code counts against the limits of the places where codes are used.
- The session says if someone works in the kitchen, so their own phone does not offer them a new restaurant.
- Clearer words, in English and Spanish, when the POS or the stock needs someone.

Nothing was taken out of the API, and no existing server test changed what it expects, so the app that testers have keeps working.

## Steps

1. In the service, link the branch `development`. Leave automatic deploys off.
2. Set `RELAY_ACCEPTANCE_COMMIT` to the update's commit. Touch no other setting.
3. Deploy that exact commit. The build stops by itself if the two differ, and the old version stays up.
4. Run `node ops/acceptance/smoke.mjs https://relay-acceptance-api.onrender.com`, then ask what a made-up code is for: the answer
   is `unknown`, where the old version answers 404.

**To go back:** set `RELAY_ACCEPTANCE_COMMIT` to `b8aa58a…` and deploy that commit. The data stays.

## Rehearsal, 28 December

On a private copy: Node 24.19.0, the trial's build and start commands, two separate PostgreSQL 16 databases over verified TLS, the
trial's grants, and a fictional restaurant.

| Check | Result |
| --- | --- |
| Migrations with the new version | 0 to apply, 17 there |
| The new version with the old commit pinned | Refuses to start |
| Update | Same sign-in, tickets, stock, team, menu and recipes |
| An order that had failed before the update | Arrives once |
| Both versions running at once, as Render does while it changes over | The order arrives once; stock matches |
| Back to the old version, then forward again | Everything done meanwhile stays |
| Logs | No password, code or key |

Not rehearsed: Render itself, and PostgreSQL 17, which the trial uses.

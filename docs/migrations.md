# Database migrations and rollback

## How migrations work

- Files live in `backend/migrations/` and run in name order (`001_access.sql` …).
- The runner is `backend/src/db/migrate.ts`. It is explicit: neither the API nor the worker
  runs migrations on start. `./scripts/dev-up` runs it for the development database, and the
  test helpers run it for each disposable test database.
- Each file runs in its own transaction. A failure rolls that file back and stops.
- Applied files are recorded in `schema_migrations` with a SHA-256 checksum. If an applied file
  is edited later, the runner refuses to continue. Add a new file instead.
- Before the first pending file, the runner compares all recorded names and checksums against the
  start of the sorted release list. Unknown entries, gaps and mismatches stop the upgrade. Preserve
  the original ledger and investigate the release that wrote it. Never fill gaps by hand.
- Trial startup, reviewer setup, readiness and offline restore checks require the complete release list.
  The [012 upgrade test](../backend/test/domain/migration-preflight.test.ts) uses synthetic rows and two concurrent runners.
- An advisory lock prevents two runners from migrating the same database at once.
- The runner refuses any database that is not `relay_dev` or `relay_test_*`.
- Migrations run as the owner role (`relay_owner`). The API runs as `relay_app`, which owns
  nothing and is subject to row-level security.

Run it by hand:

```bash
cd backend && RELAY_ENV=development node scripts/migrate.ts
```

## Current migrations

| File | Contents |
| --- | --- |
| `001_access.sql` | Users, businesses, locations, stations, memberships, grants, invitations, devices, sessions, audit |
| `002_inventory_config.sql` | Ingredients, unit conversions, recipes and versions, POS connections, menu and mappings |
| `003_orders_kitchen.sql` | Orders, revisions, lines, runs, portions, attempts, station tasks, changes, handoffs |
| `004_stock_delivery.sql` | Balances, movements, reservations, counts, provider inbox, jobs, receipts, events, exceptions |
| `005_security.sql` | Default-deny row-level security for the runtime role, narrow cross-tenant lookups, wake-ups |
| `006_lookups.sql` | Lookup functions used before a tenant is known (webhook endpoint, session and device tokens) |
| `007_service_pace.sql` | Target time for a ticket; a Start that can be taken back |
| `008_setup_in_two_parts.sql` | The POS category of a menu item |
| `009_demo_restaurant.sql` | A demo restaurant, kept apart from real ones by the database |
| `010_thirteen_improvements.sql` | Hand off undo, old tickets closed by a manager, password codes for the team |
| `011_portions_stay_as_cut.sql` | A line keeps the portions it was first cut into |
| `012_who_looks_after_whom.sql` | Who may set a PIN for somebody who works at several locations |
| `013_recovery_code.sql` | The owner's recovery code |
| `014_accounts.sql` | Confirmed addresses, codes by email, remembered devices, the end of an account |
| `015_what_a_leaver_opened.sql` | Invitations and codes end with the person who made them; the POS key of a closed restaurant can be deleted |
| `016_codes_held_first.sql` | Deleting an account and pairing a device no longer block each other; deletes the POS keys of restaurants closed earlier |
| `017_change_record_without_the_name.sql` | The audit log shows "Deleted account" in place of the name of somebody who deleted their account |

## Rollback

There are no "down" migrations. That is deliberate: the stock journal and audit log are
append-only, and a schema rollback that drops or rewrites them would destroy the record the
product exists to keep.

**Development and test databases** hold only synthetic data, so the rollback is to recreate
them:

```bash
./scripts/reset-dev --yes-delete-synthetic-dev-data
```

```bash
./scripts/dev-up
```

`reset-dev` deletes only `relay_dev` and `relay_control_dev` inside the project's own
PostgreSQL under `.local/`. It refuses any other database.

**A database with real data** (none exists for this build) would follow this order instead:

1. Ship schema changes that are backward compatible with the running code (add, do not rename
   or drop).
2. Deploy code that works with both old and new schema.
3. If the code must be rolled back, roll back the code only. The additive schema stays.
4. Remove old columns in a later migration, after the old code is gone.
5. If a migration itself is wrong, fix it forward with a new migration.
6. If data was damaged, restore into a new database and follow `docs/recovery-runbook.md`.
   Never restore over the live database.

## Checks

`./scripts/verify` creates fresh test databases, applies every migration from zero and runs the
whole suite against them, so a migration that does not apply cleanly fails verification.

014 to 017 only add to what the server at `001fcc0` uses, with two exceptions: 016 deletes the POS keys of closed
restaurants, which nobody can open any more, and 017 takes the names of deleted accounts out of the change record.
On 26 December 2026 all 186 tests of that server passed on a database with all four, so the code can go back while the
database stays.

# Recovery runbook

Use this when a location's operational database is lost or damaged and has to be restored from
a backup. A restored copy is older than what staff saw on their screens. RELAY treats that as
"history may be missing" and does not guess.

This build has no hosted environment. The procedure below has been exercised only as a drill
against disposable local test databases.

## The rules RELAY enforces

1. **A new epoch.** Each location has an authority epoch. Recovery allocates a new one from a
   registry kept in a separate database, outside the restore. The new epoch is always higher
   than any ever issued, even if the restored copy remembers an older one.
2. **Fencing.** Commands and stream cursors carry the epoch. Anything still holding the old
   epoch is refused (`AUTHORITY_EPOCH_MISMATCH`) or told to reload (`reset.required`).
3. **Quarantine.** Open orders and every stock balance are marked uncertain.
4. **No normal work during recovery.** Commands return `LOCATION_IN_RECOVERY`. POS deliveries
   are stored but not applied.
5. **Recorded reconciliation.** A person records a decision for each quarantined order and
   balance. Service resumes only when none are left (`RECONCILIATION_INCOMPLETE` otherwise).
6. **Everything is audited**: who started recovery, each decision, who resumed.

## Procedure

### 1. Stop and fence the old writer

Stop the old API and worker. Make sure they cannot come back and write: remove their database
credentials or network path. Write down what you did; the tool requires that text.

### 2. Restore into a new, isolated database

Restore the newest good backup into a **new** database. Never restore over the damaged one;
keep it for investigation. Do not restore the registry database: it was never part of the
operational backup.

### 2a. Verify account deletions before starting any public service

Keep the API, worker, provider callbacks and sign-ins fenced. An epoch alone cannot tell whether an account deletion is missing. Recover committed history through the last acknowledged writes, including all transfers and restaurant closures. Recover to a separate target from point-in-time history or a verified complete journal. Never change just a user status or blindly run the account-ending routine on an old snapshot. It could undo ownership choices.

On the isolated synthetic trial only, compare the current authoritative source with the restored target using one-off private settings in the [hosting procedure](review/relay-hosting.md). Run `cd backend && node scripts/acceptance-restore-check.ts`. Both sets of migrations must match. For every authoritative deleted user the target must have a scrubbed identity and audit labels, no active session and no usable membership PIN. Compare access, invitation and ownership records, suspended businesses, free-text retention, outstanding jobs and stock separately. Record counts and time boundaries, never identifiers or plaintext. Rotate trial secrets and revoke old sessions before reopening.

**Stop on any mismatch or missing authoritative source.** Use a later restore point, replay the complete transactions and repeat. If proof is unavailable, keep recovery closed. For a disposable synthetic trial, obtain approval for a fresh isolated dataset instead of reopening stale users. Production requires independent durable deletion evidence and a tested restoration process before activation. The comparison is a manual gate, not automatic replay. The disposable regression in `backend/test/domain/restore-privacy.test.ts` demonstrates a stale copy being refused and a later copy passing.

### 3. Begin recovery

Run the recovery tool against the restored database and the registry. It needs the location,
the fencing evidence (at least a sentence) and a reason. It:

- reads the last epoch issued and the last sequence acknowledged to clients from the registry,
- issues the next epoch,
- puts the location into recovery and quarantines open orders and balances,
- reports how many acknowledged changes are missing from the restored copy.

In code this is `beginRecovery(ownerUrl, registry, { locationId, fencingEvidence, reason })`
in `backend/src/app/recovery.ts`.

### 4. Start the service on the restored database

The app shows a recovery screen to owners and managers. Kitchen devices show that the location
is being recovered and take no actions.

### 5. Reconcile

For each listed order: check it against the POS and the pass, then **confirm** its state. If
the order needs changing (for example it was handed off while the system was down), confirm it
first; the normal kitchen actions work again after service resumes.

For each ingredient choose one of:

- **Accept** — the balance matches the shelf.
- **Set counted quantity** — enter what is physically there. RELAY appends one
  `recovery_adjustment` movement for the difference, attributed to you.

Each decision can be recorded once.

### 6. Resume

Resume service. New commands and cursors carry the new epoch. Devices that were open reload
automatically when they reconnect.

### 7. Afterwards

- Run a POS reconciliation so orders taken while RELAY was down are picked up.
- Keep the damaged database and the recovery report until the incident is closed.

## Drill

```bash
./scripts/recovery-drill
```

The drill runs entirely on disposable `relay_test_*` databases and never touches `relay_dev`.
It:

1. runs a small restaurant and takes a backup,
2. keeps working after the backup (starts a burger, receives 2 kg of beef) so the backup is
   stale,
3. stops the old system, restores the backup into a new database,
4. checks that recovery refuses to start without fencing evidence,
5. begins recovery and checks the new epoch is 2 and the report counts the missing changes,
6. checks that normal commands and POS deliveries change nothing during recovery,
7. checks that a command with the old epoch is refused and that resuming early is refused,
8. records a decision for every order and balance (beef is set to the counted 6.850 kg),
9. resumes, and checks new work carries epoch 2, old cursors are told to reload, and the audit
   log and the journal show what was done.

The backup step uses `pg_dump` and `pg_restore` when the PostgreSQL installation has them. The
project-local PostgreSQL that `./scripts/dev-up` installs on a Mac does not include them, so
there the drill stops the system briefly and takes a database copy instead. Force that path
anywhere with `RELAY_BACKUP_MODE=copy`.

## What is not covered

- Hosted backups, point-in-time recovery and their retention. No hosting has been chosen.
- Restoring the registry itself. It needs its own, independent backup in a hosted setup.
- A real POS: reconciliation after recovery has only been run against the Simulated POS.

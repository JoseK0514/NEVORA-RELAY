# Privacy policy, terms and support: what is still open

The three texts are drafts. **None is published, approved or read by a lawyer.** Parts that depend on a decision
are marked in the texts themselves (`{{…}}` in `legal/content.mjs`), and every screen and page shows them as open.

## Where things are

| What | Where |
| --- | --- |
| The words, English and Spanish | `legal/content.mjs`, and nowhere else |
| Web pages without a script, for `/privacy`, `/terms`, `/support` and the same under `/es` | `legal/html.mjs`; `web/vite.config.ts` serves them and puts them in the build |
| In the app: Welcome, My account, making an account | `ios/Relay/Features/Access/LegalViews.swift` |
| In the browser: pairing, sign-in, My account, making an account | `web/src/ui/Legal.tsx`, `LegalBook.tsx` |

**To approve:** settle the marked parts, set `approved = 'YYYY-MM-DD'` in `legal/content.mjs`, run
`node legal/build.mjs write`. The build refuses an approved text that still has a marked part. Until then a release
build shows neither the texts nor a link to them. The web release does not contain them; the app does, as the file
`Legal.json` that nothing opens, and `scripts/release-preflight` does not call such a build ready.

## Given by José on 26 December 2026

VELANI LLC, 1654 Calle Tulipan, Suite 100, San Juan, PR 00927. support@thevelani.com for privacy and support. An
answer within two business days, Monday to Friday, without Puerto Rico public holidays. First market: Puerto Rico.

Proposed addresses, not live and not checked to exist: `https://api.relay.nevora.team`,
`https://relay.nevora.team/privacy`, `https://relay.nevora.team/support`. The settings in `ios/Config` stay empty until they answer.

## Open

| Decision | In the draft now | Who |
| --- | --- | --- |
| Restaurant history | 3 years, rolling (proposal, not built) | José, then Codex |
| Closed restaurant | 90 days (proposal, not built) | José, then Codex |
| Technical and security logs | 90 days (proposal, not built) | José, then Codex |
| Backups | At most 30 days (proposal, no backups exist) | José, then Codex |
| Names in the change record after an account is deleted | Marked as open; see below | José |
| Hosting company and region; email company | Marked | Codex, José |
| Encryption in transit | Marked until the server is hosted | Codex |
| Who at VELANI can reach stored data | Marked | José |
| Days to finish a privacy request | 30 | José, lawyer |
| Youngest age | 13 | José, lawyer |
| Notice before a change of the texts; notice if Relay ends | 30 days; 60 days | José, lawyer |
| Price, billing, refunds | Marked. Also decides the rules for payments in the app | José |
| Limit of liability, governing law | Marked; Puerto Rico proposed | Lawyer |
| Phone number to publish | Marked. Apple's minimum terms ask for one if the terms replace Apple's own | José |

Also needed: a working mailbox behind support@thevelani.com, and an Apple Developer team that belongs to VELANI LLC or a reason why not.

## Rules the texts were written against

Not legal advice; a lawyer in Puerto Rico should read the texts.

- **Puerto Rico, Law 39-2012 and DACO Regulation 8568:** a policy names the business, the kinds of information, who it is
  shared with, how changes are announced and from when, "Do Not Track", and whether others can collect. A policy that does
  not match what really happens can be fined. This is why a retention period may not be published before it works.
  [Summary by a law firm](https://www.mcvpr.com/media/publication/366_DACO_Regulation_on_Privacy_Policy.pdf)
- **Law 111-2005:** a data breach is reported to DACO within 10 days (from summaries, not from the law itself).
- **Apple:** a privacy policy in App Store Connect and in the app (5.1.1), a support page with an easy way to write (1.5),
  deleting an account in the app (5.1.1(v)). [Guidelines](https://developer.apple.com/app-store/review/guidelines/),
  [minimum terms](https://www.apple.com/legal/internet-services/itunes/dev/minterms/)

## Personal information that stays after an account is deleted

Tested on 26 December 2026: a manager with work, invitations and changes was deleted on a test database, and every
text column of every table was searched for the name and the email address.

| Where | What stays |
| --- | --- |
| `audit_events.actor_label` | The name as it was, on each change the person made |
| `audit_events.detail`, key `member` | The name, on changes others made to the person's access |
| `audit_events.reason`, `invitations.grant_reason` | A name somebody typed into a reason, for example "Covers for Zelda" |
| Anywhere | The email address: not found |

The owner's change record shows these names. Everywhere else the person is "Deleted account".

**Recommended, not built:** when an account is deleted, put "Deleted account" in place of the name in `actor_label`
and `detail.member`. What was done, when, and the number that ties one person's changes together stay, so the record
still explains the stock. The app's database role cannot change this table, so it needs one narrow function called by
the deletion. Reasons that people typed cannot be cleaned reliably; they go when the retention period ends. The other
choice is to keep the names for a stated time and say so in the policy.

## For Codex: before a retention period can be promised

- Today only expired codes, sign-in throttling and old live-update events are erased. No job erases restaurant data.
- `stock_movements` and recipe versions refuse changes by trigger, and on-hand amounts live in `stock_balances`. A rolling
  three years needs its own database role and a check that on-hand amounts are the same before and after.
- Restoring a backup brings deleted accounts back. Deletions made since the backup must be applied again before the server opens.
- The server's log has network addresses. It needs the 90 days wherever the host stores it.
- An owner may want a copy of the records before the 90 days after closing end. The app has no complete export.
- Behind a proxy, the server must be told which proxy to trust, or sign-in limits count everybody as one address.
- Try any such job on fictional data first. None was run here.

# Privacy, terms and support

## Approved private trial · 27 December 2026

José approved the six English and Puerto Rico Spanish trial notices and confirmed that support@thevelani.com is monitored with a two-business-day response goal. No email was sent. This approval covers the private iOS trial and the six information pages only. It does not imply a legal review or approval for commercial operation.

| Language | Privacy | Terms | Support |
| --- | --- | --- | --- |
| English | [Privacy](https://relay.nevora.team/privacy) | [Terms](https://relay.nevora.team/terms) | [Support](https://relay.nevora.team/support) |
| Español | [Privacidad](https://relay.nevora.team/es/privacy) | [Términos](https://relay.nevora.team/es/terms) | [Soporte](https://relay.nevora.team/es/support) |

The `iosTrial` export in [content.mjs](../../legal/content.mjs) is the approved text. Run `node legal/ios-trial.mjs check` and `node --test legal/ios-trial.test.mjs`. Debug and Acceptance both bundle `ios/Config/Trial/Legal.json`. The app labels fictional environments **Demo** while preserving the underlying server environment. The system sheet reads it locally. The Vercel deployment serves only the six notices and their assets. The root returned 404. The website remains on hold.

## Production drafts

The separate production texts remain unapproved. Open items use `{{…}}` in `legal/content.mjs`. Review the drafts in source. Only Release packages the separate production resource. All iOS builds hide undated notices and unresolved decisions.

## Where things are

| What | Where |
| --- | --- |
| The words, English and Spanish | `legal/content.mjs`, and nowhere else |
| Web pages without a script, for `/privacy`, `/terms`, `/support` and the same under `/es` | `legal/html.mjs`; `web/vite.config.ts` serves them and puts them in the build |
| In the app: Welcome, My account, making an account | `ios/Relay/Features/Access/LegalViews.swift` |
| In the browser: pairing, sign-in, My account, making an account | `web/src/ui/Legal.tsx`, `LegalBook.tsx` |

**For production approval**, settle the marked parts, set `approved = 'YYYY-MM-DD'` in `legal/content.mjs`, run
`node legal/build.mjs write`. The build refuses an approved text that still has a marked part. Until then a release
build shows neither the texts nor a link to them. The web release does not contain them; the app does, as the file
`Legal.json` that nothing opens, and `scripts/release-preflight` does not call such a build ready.

## Given by José on 26 December 2026

VELANI LLC, 1654 Calle Tulipan, Suite 100, San Juan, PR 00927. support@thevelani.com for privacy and support. An
answer within two business days, Monday to Friday, without Puerto Rico public holidays. First market: Puerto Rico.

The production API proposal remains unapproved. The privacy and support addresses now serve the trial notices only. Keep `ios/Config/Release.xcconfig` empty until the production service and production notices are separately approved and verified. The approved trial values live in `ios/Config/Acceptance.xcconfig`.

José already chose anonymized change history. Migration 017 implements it. See the deletion section below.

## Open

| Decision | In the draft now | Who |
| --- | --- | --- |
| Restaurant history | 3 years, rolling (proposal, not built) | José, then Codex |
| Closed restaurant | 90 days (proposal, not built) | José, then Codex |
| Technical and security logs | 90 days (proposal, not built) | José, then Codex |
| Backups | At most 30 days proposed. Local restore rehearsed, managed production backup unverified | José, then Codex |
| Hosting company and region; email company | Marked | Codex, José |
| Encryption in transit | Marked until the server is hosted | Codex |
| Who at VELANI can reach stored data | Marked | José |
| Days to finish a privacy request | 30 | José, lawyer |
| Youngest age | 13 | José, lawyer |
| Notice before a change of the texts; notice if Relay ends | 30 days; 60 days | José, lawyer |
| Price, billing, refunds | Marked. Also decides the rules for payments in the app | José |
| Limit of liability, governing law | Marked; Puerto Rico proposed | Lawyer |
| Phone number to publish | Marked. Apple's minimum terms ask for one if the terms replace Apple's own | José |

The VELANI LLC team and monitored support address were confirmed on 27 December. Production support coverage and delivery still require verification.

## Rules the texts were written against

Not legal advice; a lawyer in Puerto Rico should read the texts.

- **Puerto Rico, [Law 39-2012](https://bvirtualogp.pr.gov/ogp/Bvirtual/leyesreferencia/PDF/39-2012.pdf#page=4) and DACO Regulation 8568:** a policy names the business, the kinds of information, who it is
  shared with, how changes are announced and from when, "Do Not Track", and whether others can collect. A policy that does
  not match what really happens can be fined. This is why a retention period may not be published before it works.
  [Summary by a law firm](https://www.mcvpr.com/media/publication/366_DACO_Regulation_on_Privacy_Policy.pdf)
- [Law 111-2005, Article 3](https://bvirtualogp.pr.gov/ogp/Bvirtual/leyesreferencia/PDF/111-2005.pdf#page=3) sets a ten-day period from detection for reporting a covered incident to DACO. Affected-person notice has its own timing. Escalate immediately to counsel to assess applicability and all notification duties.
- **Apple:** a privacy policy in App Store Connect and in the app (5.1.1), a support page with an easy way to write (1.5),
  deleting an account in the app (5.1.1(v)). [Guidelines](https://developer.apple.com/app-store/review/guidelines/),
  [minimum terms](https://www.apple.com/legal/internet-services/itunes/dev/minterms/)

## Personal information that stays after an account is deleted

José decided on 26 December 2026 that the change record does not keep the name. Database step 017 does it, also for
accounts deleted before it. The server's tests delete a manager who made changes and whose access others changed, and
search every column of every table for the name and the address.

| Where | What stays |
| --- | --- |
| `audit_events` | What was done, when, on which device, and the id that ties one person's changes together. The name is "Deleted account" |
| `audit_events.reason`, `invitations.grant_reason` | A name somebody typed into a reason, for example "Covers for Zelda" |
| The name or the email address anywhere else | Not found |

Free text may include names. An automatic retention purge has not been implemented.

## For Codex: before a retention period can be promised

- Today only expired codes, sign-in throttling and old live-update events are erased. No job erases restaurant data.
- `stock_movements` and recipe versions refuse changes by trigger, and on-hand amounts live in `stock_balances`. A rolling
  three years needs its own database role and a check that on-hand amounts are the same before and after.
- An old backup can bring deleted accounts back. Follow the [restore gate](../recovery-runbook.md) and verify the complete deletion and ownership history before reopening.
- Inventory provider access logs, including IP addresses, before selecting or promising any retention period. Acceptance uses sanitized application logs.
- An owner may want a copy of the records before the 90 days after closing end. The app has no complete export.
- Behind a proxy, the server must be told which proxy to trust, or sign-in limits count everybody as one address.
- Try any such job on fictional data first. None was run here.

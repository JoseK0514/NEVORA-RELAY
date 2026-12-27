# What Relay knows about people, and why

The source for the answers in App Store Connect, the privacy policy and
`ios/Relay/Resources/PrivacyInfo.xcprivacy`. `scripts/release-preflight` compares the manifest inside a built app
with the kinds listed here. Checked against the code; when the code changes, change both.

Relay does not track anyone, shows no ads, sells nothing, and has no analytics, replay or third-party library in
the app. It never asks for location, camera, photos, contacts, microphone or notifications.

## In the restaurant's records on the server

| What | Whose | Why | Who else gets it | Kind in the manifest |
| --- | --- | --- | --- | --- |
| Name | Owner, managers, kitchen staff | Shows who did what; the list of names on a shared screen | Colleagues in the same restaurant | Name |
| Email address | The same | Signing in, codes, invitations | The owner sees the team's. A mail service, once one is approved | Email address |
| Password, PIN, recovery and invitation codes | The same | Signing in | Nobody. Only hashes are stored | (never readable) |
| Account number | The same | Connects a person with their role and their work | Nobody | User ID |
| Paired devices and sign-ins: a label such as "Grill tablet" or "iPhone", a random number given by Relay, times | The same | Shared screens; "where am I signed in" | The owner sees the paired devices | Device ID |
| Notes, reasons, recipes, items, counts, deliveries | Written by staff | The kitchen and its stock | Colleagues | Other user content |
| Who started, finished, handed off, corrected or changed something, and when | Staff | Stock that adds up, the order's history | Colleagues with that permission | Other data |
| Tickets: items, amounts, table label, notes typed at the POS | Guests of the restaurant, usually without a name | Cooking the order | Colleagues | Not collected from the app's user; comes from the restaurant's POS |

- Everything above is linked to the person's account, and used only to make the app work.
- A **location** in Relay is a restaurant's address book entry with a time zone. It is not GPS, and the manifest does not declare location.
- A note typed at a POS can contain anything, also a guest's name or an allergy. Relay shows it to the kitchen. The apps look for one thing in it, words that speak
  of an allergy, to show them larger; that happens on the screen and nothing about it is stored or sent.
- The acceptance launcher disables ordinary request logging. It records worker event names, outcomes and types, and a generic API error. Confirm any IP addresses, request IDs, retention and access in the actual hosting and proxy logs before certifying the disclosures.
- To slow down guessing and unwanted messages, the database counts tries for each address on the network and each email
  address. These counts are deleted a day after the last try.
- Somebody who asked for a code to sign up and never used it: their email and name are deleted a day after the code ended.
- The key to a restaurant's POS is stored encrypted. It is deleted when the restaurant is closed. After an ordinary
  disconnect it stays, because orders that had already arrived may still have to be read; nothing deletes it later.
- The original message from a POS is kept so that a mistake can be repaired. Today the only POS is the simulated one.

## On the iPhone or iPad

| What | Where | Until |
| --- | --- | --- |
| The key of the sign-in, the key of a paired device | Keychain, this device only, not in backups to other devices | Signing out, unpairing, or the account is deleted |
| Lock with Face ID: the account it was turned on for | Keychain, the same | Turning it off, signing out, pairing the device, or the account is deleted |
| The restaurant last chosen, sound on or off | App preferences (UserDefaults, reason CA92.1) | Deleting the app |
| Tickets and stock on the screen | Memory only | Closing the app |

Face ID and Touch ID: iOS answers yes or no. Relay never sees a face or a fingerprint.

## How long, and what deleting does

- A person deletes their account in **Setup → My account → Delete account**. It happens at once. Name, email,
  password, PINs, codes and sign-ins are removed. See `docs/architecture/accounts.md`.
- The restaurant's own tickets, stock history and audit log stay, and show "Deleted account" in place of the name.
  What stays exactly: `docs/apple/legal-decisions.md`.
- **Open** · Record, log, backup and closed-restaurant retention periods remain proposals. There is no general purge job. See [open decisions](legal-decisions.md#open) and the [restore gate](../recovery-runbook.md#2a-verify-account-deletions-before-starting-any-public-service).

## Companies that would receive data

The hosted acceptance plan is synthetic only, with no mail. The earlier private QA service is separate. Confirm the actual host, database, mail and POS processors and their retention before publishing any policy. Confirm diagnostic sharing and App Store disclosures against the final build and Apple settings.

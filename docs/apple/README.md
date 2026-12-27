# Getting Relay ready for Apple

The private build of **Relay by Velani** is signed and exported locally for internal testing. The [release record](../review/relay-release-handoff.md) separates Apple upload, tester access and production approval.

| Item | State | Evidence, or what is missing |
| --- | --- | --- |
| Separate acceptance and release builds | Prepared | `ios/Config/Acceptance.xcconfig`, `Release.xcconfig`; schemes "Relay Acceptance" and "Relay" |
| No placeholder, local or development address can ship | Prepared | The app ignores them (`ServerAddress.swift`, `ServerAddressTests`); `scripts/release-preflight` refuses them (6 tests) |
| Trial server | Live for the approved window | [Isolated Render and Neon trial](../review/relay-hosting.md). Cellular and reconnect on physical devices remain open. |
| Name and bundle ID | Registered with VELANI LLC | Relay by Velani, `com.nevora.relay`. Home screen name Relay. Development uses Relay Dev and `com.nevora.relay.dev`. |
| Development screens are not in the release app | Checked in every iOS build | Workflow step "Acceptance and Release builds may go to Apple" |
| Demo is recognisable as fictional | In the app | Band on every demo screen; its own stock and records |
| Delete account in the app | See the account tracker | `docs/architecture/accounts.md`, A-list in `docs/review/` |
| Privacy manifest inside the built app | Checked in every iOS build | `PrivacyInfo.xcprivacy`; same step |
| Data map | Done | `docs/apple/data-map.md` |
| Privacy, terms and support | Approved for this trial only | Six public notices and matching in-app sheets. See [production decisions](legal-decisions.md). |
| Encryption | Prepared | `docs/apple/export-compliance.md`; José confirms |
| Reviewer walkthrough and What to Test | [English and Spanish](review-notes.md) | José has a synthetic account. Physical two-device walkthrough and separate App Review access remain open. |
| Signed archive and TestFlight | Checked locally | Internal-only IPA for 0.1.0 (1). No upload or tester assignment. |

## Before an upload

```bash
./scripts/release-preflight "PATH/Relay.app" --host APPROVED_HOST --privacy APPROVED_PAGE --support APPROVED_PAGE --build NUMBER
```

`PATH` is `Relay.xcarchive/Products/Applications`. The person who approved the addresses types them; the command compares them with the
app and answers "Ready to send" or says what is wrong. It cannot see what only a device shows.

## The build

| | |
| --- | --- |
| Project, schemes | `ios/Relay.xcodeproj`; "Relay" archives Release, "Relay Acceptance" archives Acceptance |
| Devices, system | iPhone and iPad, iOS 18.0 or later |
| Version, build | 0.1.0 (1). Each upload needs a higher build number |
| Built with | Local technical archives used Xcode 27.2 and SDK 27.2. See [submission requirements](submission-draft.md#archive-and-upload-gate) |
| Entitlements | Signed for VELANI LLC, beta reporting on and debugging off. See [the release record](../review/relay-release-handoff.md). |
| Icon | 1024 × 1024, no transparency |
| Libraries | None |

## How people get Relay (record for the business questions)

- Local development supports self-service signup. The synthetic acceptance launcher uses privately prepared accounts and no real email. Commercial access and pricing remain undecided.
- What restaurants sell with Relay's help is food, outside the app.
- **Decision for José, before any price exists:** if software access will cost money, whether it is sold in the app (Apple's
  in-app purchase) or by contract with businesses. Being for businesses is not by itself an exception to Apple's rules.
  Until that is decided, the app gets no price, no paywall and no link to a purchase.

## Decisions

| Who | What |
| --- | --- |
| José | Apple upload, tester scope, distribution model, review contact, pricing, production notices and retention, export compliance confirmation |
| José | Whether the owner's own PIN keeps opening everything the owner can do on a shared device in manager mode. It has worked this way since the first build and was left as it is. A PIN of four to eight digits is easier to watch or guess than a password; the alternative is that only the password opens what belongs to the owner alone |
| Codex | Trial monitoring and shutdown, production hosting plan, review account when authorized, test mail path |
| Both | Which commit is archived, and that the archive comes from exactly that commit |

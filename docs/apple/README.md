# Getting Relay ready for Apple

What is done, what waits, and for whom. "Proved" names its evidence. Nothing here was uploaded, signed or
published for distribution. See the [candidate and decision record](../review/relay-release-handoff.md) for the latest rehearsals.

| Item | State | Evidence, or what is missing |
| --- | --- | --- |
| Separate acceptance and release builds | Prepared | `ios/Config/Acceptance.xcconfig`, `Release.xcconfig`; schemes "Relay Acceptance" and "Relay" |
| No placeholder, local or development address can ship | Prepared | The app ignores them (`ServerAddress.swift`, `ServerAddressTests`); `scripts/release-preflight` refuses them (6 tests) |
| Approved server, reached from outside the office | **Blocked** | Needs hosting (Codex, José). Then: sign in, live tickets, Wi-Fi off and on, from another network |
| Name and bundle ID | Prepared | Relay, `com.nevora.relay`; development is "Relay Dev", `com.nevora.relay.dev`. José confirms the app record: the ID cannot change after the first upload |
| Development screens are not in the release app | Checked in every iOS build | Workflow step "Acceptance and Release builds may go to Apple" |
| Demo is recognisable as fictional | In the app | Band on every demo screen; its own stock and records |
| Delete account in the app | See the account tracker | `docs/architecture/accounts.md`, A-list in `docs/review/` |
| Privacy manifest inside the built app | Checked in every iOS build | `PrivacyInfo.xcprivacy`; same step |
| Data map | Done | `docs/apple/data-map.md` |
| Privacy policy, terms and support | Drafted in English and Spanish, in the app and as web pages. **Waiting for José** | The words are in `legal/content.mjs` and nowhere else. What is still open, and for whom: `docs/apple/legal-decisions.md`. A draft shows in development builds only; `release-preflight` and `web/e2e/release.mjs` check that |
| Encryption | Prepared | `docs/apple/export-compliance.md`; José confirms |
| Reviewer walkthrough, Spanish walkthrough, What to Test | Draft | `docs/apple/review-notes.md`; needs the hosted server, an account and a verified two-device walkthrough |
| Signed archive, devices, TestFlight | **Blocked** | Needs the Apple Developer team. Unsigned technical rehearsals only |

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
| Entitlements | No custom app entitlements declared. Inspect the actual signed app and profile before upload |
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
| José | App record and permanent bundle ID; Developer team; how it is distributed; review contact; prices; privacy policy and support pages; how long records are kept; the encryption answer |
| José | Whether the owner's own PIN keeps opening everything the owner can do on a shared device in manager mode. It has worked this way since the first build and was left as it is. A PIN of four to eight digits is easier to watch or guess than a password; the alternative is that only the password opens what belongs to the owner alone |
| Codex | Hosted HTTPS server and database for acceptance, apart from production; the mail service behind `Mailer`; the reviewer's account and a fictional restaurant there |
| Both | Which commit is archived, and that the archive comes from exactly that commit |

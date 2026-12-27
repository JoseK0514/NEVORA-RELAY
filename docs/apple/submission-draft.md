# Relay · submission worksheet

**Draft for José. No listing, release, pricing, age rating or disclosure has been submitted.** The working copy describes the simulated build. Recheck the product description against the actual approved operating model before an App Store release.

| Field | English | Español de Puerto Rico |
| --- | --- | --- |
| Proposed name | Relay | Relay |
| Subtitle | Kitchen tickets and inventory | Órdenes e inventario |
| Promotional text | Try a sample kitchen. Follow an order from the grill to the pass and see which ingredients it used. | Prueba una cocina de muestra. Sigue una orden desde la parrilla hasta el pase y revisa los ingredientes que se usaron. |
| Keywords | restaurant,station,orders,recipes,ingredients,stock,shift,prep,handoff | restaurante,cocina,estación,recetas,ingredientes,turno,preparación,pase |
| Suggested category | Business | Economía y empresa |

### Description

Relay helps restaurant teams see what to cook, what changed and what is ready to hand off. Cooks can start a portion, mark it ready or correct a mistake. The pass shows what is still missing. Managers can check each order against recipe stock and follow up on updates that did not arrive.

This preview uses a fictional restaurant and sample orders. It does not connect to a live point of sale or take payments. Use the supplied trial account. Information entered on one device is shared with authorized members of that restaurant.

### Descripción

Relay ayuda al equipo a ver qué hay que preparar, qué cambió y qué está listo para entregar. En la cocina puedes empezar una porción, marcarla como lista o corregir un error. En el pase ves qué falta. Quien administra el restaurante puede revisar el consumo de ingredientes y atender los avisos de órdenes pendientes.

Esta versión de prueba usa un restaurante ficticio y órdenes de muestra. No se conecta a un punto de venta real ni procesa pagos. Usa la cuenta de prueba. Las personas autorizadas del restaurante pueden ver los datos que ingreses.

## Business and disclosure decisions

* Confirm the permanent name, availability of `com.nevora.relay`, VELANI LLC team and agreements in the owning Apple account. Project version 0.1.0 and build 1 are working settings. Verify the next unused build number for the selected app and train immediately before archiving. Development build 3 was previously reported installed and build 4 unconfirmed. Neither reserves a TestFlight number.
* Recommend one internal tester, José, only if eligible in that team. Confirm the group has no automatic distribution before upload. Otherwise plan separate external beta review. Do not add broader team permissions for convenience. Public, unlisted and custom business distribution require a separate choice. Puerto Rico is the initial market. No storefront or billing selection was made.
* No paid items or checkout exist here. Leave price, billing, refunds and sales channel unset pending the operating model and [App Review policy](https://developer.apple.com/app-store/review/guidelines/). The trial does not authorize a commercial plan.
* Proposed support and privacy contact is support@thevelani.com with the existing two-business-day response commitment. Confirm routing, coverage, review contact name, phone, email and availability privately. A mailbox address is not proof of delivery. No real communication was sent.
* Use the [data map](data-map.md). Name, email, account ID, device ID, other user content and other data are candidate linked app-functionality disclosures. No tracking, ads or replay. Confirm host log, IP, provider and support handling before certifying [App Privacy details](https://developer.apple.com/app-store/app-privacy-details/). UserDefaults reason CA92.1 and collection entries must match the final bundle. Face ID stays on the device. The signed binary and hosted behavior both require inspection.
* [Export worksheet](export-compliance.md) proposes system-only encryption. The unsigned bundles set ITSAppUsesNonExemptEncryption to false. The account holder must confirm this answer again against the signed app and all dependencies.
* [Age rating](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating) is pending Apple’s questionnaire. Document staff-entered content and role-restricted sharing. There is no public social feed, gambling, simulated betting, ads, unrestricted browser or marketed children’s experience. Review all prompts and any terms-based minimum before accepting Apple's calculated rating. Do not infer a rating from the draft minimum age.
* Review the [legal decisions](legal-decisions.md) in both languages. Name anonymization is decided. Hosting and email processors, access, retention and purge, privacy response, terms, notices, governing law, liability, phone and commercial terms still need approval. Keep `legal/content.mjs` as the only text source. Do not publish before approval, generation and verification of all six localized pages, TLS and contact routes.
* [Reviewer notes and What to Test](review-notes.md) include the two-device walkthrough. Store screenshots must come from the signed app with approved fictional content and no private identifiers. Capture the two supported device families, both languages and the corresponding [Apple screenshot sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/). Suggested sequence is a station ticket, a late change, Pass readiness, inventory movement and Today. Do not submit development screenshots.

## Archive and upload gate

[Minimum in force](https://developer.apple.com/news/upcoming-requirements/) since 28 April 2026 is Xcode 26 with the iOS/iPadOS 26 SDK or newer. [Apple’s submission page](https://developer.apple.com/app-store/submitting/) announces the next SDK generation for April 2027. Recheck at signing. Local Xcode 27.2, SDK 27.2, minimum target iOS 18.

1. Pin the candidate on a clean checkout. Preserve the SHA, approved endpoint list and SHA-256 of each configuration override separately. Check that all application source and legal resources are identical. Only addresses, build identity, signing and resulting packaging may differ. Any product edit needs fresh tests and approval.
2. Check the team, app record, account role, agreement state, App Store distribution identity, profile expiry and app ID, and the next build from App Store Connect. The project has no team set. Local identity counts do not prove a match. Both schemes use `com.nevora.relay` and cannot be installed together as distinct apps.
3. Only after verifying the actual addresses and legal approval, build from the same source with approved values supplied independently. The variables below are deliberately unset. Never use an example domain. No automatic provisioning, network mutation or upload is part of this command.

```bash
set -eu
: "${TEAM:?}" "${BUILD:?}" "${ARCHIVES:?}" "${PRIVACY:?}" "${SUPPORT:?}"
: "${ACCEPTANCE_HOST:?}" "${RELEASE_HOST:?}"
test "$ACCEPTANCE_HOST" != "$RELEASE_HOST"
for config in Acceptance Release; do
  scheme=Relay
  host=$RELEASE_HOST
  if [ "$config" = Acceptance ]; then
    scheme="Relay Acceptance"
    host=$ACCEPTANCE_HOST
  fi
  archive="$ARCHIVES/$config-$BUILD.xcarchive"
  test ! -e "$archive"
  xcodebuild archive -project ios/Relay.xcodeproj -scheme "$scheme" \
    -destination 'generic/platform=iOS' -archivePath "$archive" \
    DEVELOPMENT_TEAM="$TEAM" CURRENT_PROJECT_VERSION="$BUILD" \
    RELAY_API_HOST="$host" RELAY_PRIVACY_PAGE="$PRIVACY" RELAY_SUPPORT_PAGE="$SUPPORT"
  app="$archive/Products/Applications/Relay.app"
  codesign --verify --deep --strict "$app"
  ./scripts/release-preflight "$app" --host "$host" --privacy "$PRIVACY" --support "$SUPPORT" --build "$BUILD"
done
```

4. For trial-only signing, run only the Acceptance iteration with its verified host. Release can wait for its own approval. Review the actual signing certificate and profile, team and application entitlements, expiration, absence of get-task-allow, device families, orientations, version, icon alpha, privacy manifest, legal content, ATS, localization, no development URLs or test controls, and the exported distribution signature. Inspect privately. A profile's presence alone does not prove distribution signing.
5. Before asking for an upload, present the exact path, digest, source SHA, build number, verified distribution identity, acceptance URL, signed preflight, evidence, limitations, proposed group and rollback. After upload authorization, verify processing and export compliance. Obtain separate distribution authorization before adding access. Confirm José can actually see and install the correct build using [TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview), then repeat the physical trial. Never submit to the App Store or promote production under a beta approval.

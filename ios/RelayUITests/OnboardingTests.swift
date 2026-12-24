import XCTest

/// A brand-new restaurant, set up end to end through the app: account, restaurant, Simulated POS,
/// stations, ingredients with opening counts, a recipe, routing, a staff invitation and a paired
/// kitchen device. Midway the app is closed and reopened to prove setup progress is kept by the
/// server. It finishes with the invited cook unlocking the paired device.
final class OnboardingTests: RelayUITestCase {
    func testFreshRestaurantSetupResumeInviteAndPair() throws {
        let stamp = Int(Date().timeIntervalSince1970)
        let ownerEmail = "owner\(stamp)@fresh.example.test"
        let ownerPassword = "fresh-kitchen-2026"
        let cookName = "Casey Cook"

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        let badge = waitFor(element("environment-badge"), "the environment badge")
        XCTAssertTrue(badge.label.contains("Development"), "The app must say it is a development build, saw “\(badge.label)”")
        capture("01-welcome")

        // Account and restaurant.
        tap("go-signup", opening: "signup-name")
        type("Olive Owner", into: "signup-name")
        type(ownerEmail, into: "signup-email")
        type(ownerPassword, into: "signup-password")
        tap("signup-submit")
        type("Fresh Fork \(stamp)", into: "business-name", timeout: 40)
        type("Main kitchen", into: "location-name")
        capture("02-create-restaurant")
        tap("create-restaurant")

        tap("overview-setup", timeout: 150)
        waitFor(element("setup-progress"), "the setup checklist", timeout: 30)
        let api = try OwnerAPI(email: ownerEmail, password: ownerPassword)
        XCTAssertEqual(try api.setupNextStep(), "pos_connect")
        capture("03-setup-start")

        // Connect the Simulated POS. Its synthetic merchant has two locations, so the next step is
        // choosing which one this kitchen serves; the menu comes in with that choice.
        tap("setup-pos_connect")
        tap("sheet-confirm")
        waitForSetup(api, nextStep: "pos_map")
        tap("setup-pos_map", opening: "integration-status")
        capture("04-choose-pos-location")
        tap("pos-location-Main dining room", timeout: 40)
        waitForSetup(api, nextStep: "stations")
        waitFor(element("import-menu"), "the menu action once a location is chosen", timeout: 30)
        capture("04-pos-connected")
        goBack()

        // Stations.
        tap("setup-stations")
        for station in ["Grill", "Assembly"] {
            tap("add-station")
            type(station, into: "station-name")
            app.alerts.buttons["Add"].tap()
            waitFor(element("station-\(station)"), "the \(station) station", timeout: 20)
        }
        goBack()
        waitForSetup(api, nextStep: "ingredients")

        // An ingredient with its opening count.
        tap("setup-ingredients")
        tap("add-ingredient")
        type("Ground beef", into: "ingredient-name")
        type("5", into: "ingredient-opening")
        tap("sheet-confirm")
        waitFor(element("ingredient-Ground beef"), "the new ingredient", timeout: 30)
        goBack()
        waitForSetup(api, nextStep: "recipes")

        // Close the app in the middle of setup. Reopening continues where it stopped.
        app.terminate()
        launch(reset: false)
        tap("overview-setup", timeout: 60)
        waitFor(element("setup-progress"), "the setup checklist after reopening", timeout: 30)
        XCTAssertEqual(try api.setupNextStep(), "recipes", "Setup resumes at the recipe step")
        capture("05-setup-resumed")

        // A recipe: one portion uses 0.15 kg of beef.
        tap("setup-recipes")
        tap("add-recipe")
        type("House burger", into: "recipe-name")
        if !element("component-ingredient").exists { tap("add-component") }
        choose("Ground beef", in: "component-ingredient")
        type("0.15", into: "component-amount")
        capture("06-recipe-editor")
        tap("sheet-confirm")
        waitFor(element("recipe-House burger"), "the published recipe", timeout: 30)
        goBack()
        waitForSetup(api, nextStep: "mapping")

        // Routing: the imported Burger uses that recipe and needs both stations.
        tap("setup-mapping")
        tap("menu-Burger", timeout: 30)
        choose("House burger", in: "menu-recipe")
        toggleOn("menu-station-Grill")
        toggleOn("menu-station-Assembly")
        capture("07-menu-routing")
        tap("sheet-confirm")
        waitForSetup(api, nextStep: "team")
        goBack()

        // Invite a cook. The code is shown once; nothing is emailed in development.
        tap("setup-team")
        tap("invite-person")
        type(cookName, into: "invite-name")
        type("casey\(stamp)@fresh.example.test", into: "invite-email")
        toggleOn("station-toggle-Grill")
        tap("sheet-confirm")
        let invitationCode = readOneTimeCode()
        capture("08-invitation-code")
        tap("code-done")
        goBack()
        waitForSetup(api, nextStep: "device")

        // Pair a kitchen device for Grill.
        tap("setup-device")
        tap("pair-device")
        type("Grill tablet", into: "device-label")
        toggleOn("station-toggle-Grill")
        tap("sheet-confirm")
        let pairingCode = readOneTimeCode()
        tap("code-done")
        goBack()
        waitUntil("setup is complete on the server", timeout: 30) { (try? api.setupComplete()) == true }
        capture("09-setup-complete")

        // The owner signs out; the cook accepts the invitation and the device is paired.
        goBack()
        openTab("More")
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        confirmDialog("Sign out")
        waitFor(element("signin-submit"), "the sign-in screen after signing out", timeout: 40)

        tap("go-invitation", opening: "invite-code")
        type(invitationCode, into: "invite-code")
        type("casey-cooks-2026", into: "invite-password")
        type("2468", into: "invite-pin")
        tap("invite-submit")
        waitFor(element("invitation-accepted"), "the invitation confirmation", timeout: 40)
        capture("10-invitation-accepted")
        goBack()

        pair(code: pairingCode)
        waitFor(element("staff-\(cookName)"), "the cook on the paired device", timeout: 40)
        capture("11-paired-device-locked")
        unlock((name: cookName, pin: "2468"))
        waitFor(element("lock-device"), "the Grill board", timeout: 40)
        waitFor(element("board-empty"), "the empty board message", timeout: 30)
        capture("12-station-empty-board")

        // A wrong PIN is refused with a plain message and no access.
        lockDevice()
        tap("staff-\(cookName)")
        type("0000", into: "unlock-pin")
        tap("unlock-submit")
        waitFor(app.alerts.firstMatch, "the wrong-PIN message", timeout: 20)
        capture("13-wrong-pin")
        app.alerts.buttons.firstMatch.tap()
        XCTAssertFalse(element("lock-device").exists, "A wrong PIN must not unlock the device")
    }

    private func waitForSetup(_ api: OwnerAPI, nextStep: String, file: StaticString = #filePath, line: UInt = #line) {
        waitUntil("setup reaches the “\(nextStep)” step on the server", timeout: 40, file: file, line: line) { (try? api.setupNextStep()) == nextStep }
    }

    private func readOneTimeCode(file: StaticString = #filePath, line: UInt = #line) -> String {
        let label = waitFor(element("one-time-code"), "the one-time code", timeout: 30, file: file, line: line).label
        let code = label.replacingOccurrences(of: "Code ", with: "").replacingOccurrences(of: " ", with: "")
        XCTAssertFalse(code.isEmpty, "The one-time code should be readable", file: file, line: line)
        return code
    }
}

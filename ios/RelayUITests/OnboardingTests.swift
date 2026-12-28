import XCTest

private extension RelayUITestCase {
    /// iOS 26 also gives the identifier to the always-enabled toolbar wrapper.
    /// Read the actionable button, as in DailyWorkUITests.
    var sheetConfirmation: XCUIElement { app.buttons.matching(identifier: "sheet-confirm").firstMatch }
}

/// A brand-new restaurant, set up end to end through the app, in the two parts the owner sees.
/// Part 1, the kitchen: account, restaurant, Simulated POS, stations (one ready-made), the menu
/// routed a category at a time, a paired kitchen device, a staff invitation and a first ticket.
/// Part 2, stock: a recipe for a best seller with its ingredient created in the editor, then the
/// opening count. Midway the app is closed and reopened to prove setup progress is kept by the
/// server. It finishes with the invited cook seeing the test ticket on the paired device.
final class OnboardingTests: RelayUITestCase {
    func testFreshRestaurantSetupResumeInviteAndPair() throws {
        let stamp = Int(Date().timeIntervalSince1970)
        let ownerEmail = "owner\(stamp)@fresh.example.test"
        let ownerPassword = "fresh-kitchen-2026"
        let cookName = "Casey Cook"

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        try assertDevelopmentServer()
        capture("01-welcome")

        // Account and restaurant.
        tap("go-signup", opening: "signup-name")
        type("Olive Owner", into: "signup-name")
        type(ownerEmail, into: "signup-email")
        type(ownerPassword, into: "signup-password")
        tap("signup-submit")
        tap("recovery-saved", timeout: 60)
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
        tap("setup-pos")
        tap("sheet-confirm")
        waitForSetup(api, nextStep: "pos_map")
        tap("setup-pos", opening: "integration-status")
        capture("04-choose-pos-location")
        expectTarget("pos-location-Main dining room", row: true)
        tap("pos-location-Main dining room", timeout: 40)
        waitForSetup(api, nextStep: "stations")
        waitFor(element("import-menu"), "the menu action once a location is chosen", timeout: 30)
        capture("04-pos-connected")
        goBack()

        // Part 1, the kitchen. Stations: one ready-made, one with the owner's own name.
        tap("setup-stations")
        tap("preset-Grill")
        waitFor(element("station-Grill"), "the Grill station from the ready-made list", timeout: 20)
        XCTAssertFalse(element("preset-Grill").exists, "A ready-made station already added is no longer offered")
        tap("add-station")
        type("Assembly", intoAlert: "New station")
        app.alerts.buttons["Add"].tap()
        waitFor(element("station-Assembly"), "the Assembly station", timeout: 20)
        capture("05-stations")
        goBack()
        waitForSetup(api, nextStep: "routing")

        // Close the app in the middle of setup. Reopening continues where it stopped.
        app.terminate()
        launch(reset: false)
        tap("overview-setup", timeout: 60)
        waitFor(element("setup-progress"), "the setup checklist after reopening", timeout: 30)
        XCTAssertEqual(try api.setupNextStep(), "routing", "Setup resumes at the routing step")
        capture("05-setup-resumed")

        // Routing: each POS category goes to its stations in one step. Mains need both.
        tap("setup-stations")
        route("Mains", to: ["Grill", "Assembly"])
        capture("06-category-routing")
        route("Sides", to: ["Assembly"])
        route("Drinks", to: ["Assembly"])
        route("none", to: ["Grill"])
        waitForSetup(api, nextStep: "device")
        let routedMenu = try api.get("/menu")
        let stationIds = try api.stations()
        for item in (routedMenu["items"] as? [[String: Any]]) ?? [] {
            let name = item["name"] as? String ?? ""
            let expected: Set<String>
            switch item["category"] as? String {
            case "Mains": expected = [stationIds["Grill"] ?? "", stationIds["Assembly"] ?? ""]
            case "Sides", "Drinks": expected = [stationIds["Assembly"] ?? ""]
            default: expected = [stationIds["Grill"] ?? ""]
            }
            XCTAssertEqual(Set((item["stationIds"] as? [String]) ?? []), expected, "\(name) should go where its category was sent")
        }
        goBack()

        // Pair a kitchen screen for Grill.
        reveal("setup-people", "the step for screens and cooks")
        tap("setup-people")
        tap("pair-device", opening: "screen-Grill")
        // One screen for several stations needs at least one of them.
        tap("screen-several", opening: "screen-several-create")
        XCTAssertFalse(app.buttons["screen-several-create"].firstMatch.isEnabled, "A screen still needs its station")
        toggleOn("station-toggle-Grill")
        XCTAssertTrue(app.buttons["screen-several-create"].firstMatch.isEnabled)
        // For one station, its name is the only tap.
        scroll(to: element("screen-Grill"), "Grill", direction: .down)
        capture("07-add-a-screen")
        tap("screen-Grill", opening: "one-time-code")
        let screenCode = readOneTimeCode()
        tap("code-done")
        // A code alone pairs nothing: the step is done when a kitchen screen has used it.
        XCTAssertEqual(try api.setupNextStep(), "device", "Making a code does not count as a paired screen")
        try pairAnotherScreen(code: screenCode)
        goBack()
        waitForSetup(api, nextStep: "team")

        // Invite a cook. The code is shown once; nothing is emailed in development.
        reveal("setup-people", "the same step, for the cooks")
        tap("setup-people")
        tap("invite-person")
        waitFor(element("invite-name-help"), "the required name")
        XCTAssertTrue(element("invite-email-help").exists)
        XCTAssertTrue(sheetConfirmation.exists)
        XCTAssertFalse(sheetConfirmation.isEnabled)
        type(cookName, into: "invite-name")
        XCTAssertFalse(element("invite-name-help").exists)
        type("casey\(stamp)@fresh.example.test", into: "invite-email")
        XCTAssertFalse(element("invite-email-help").exists)
        XCTAssertTrue(sheetConfirmation.isEnabled)
        scroll(to: element("invite-stations"), "Only some stations")
        tap("invite-stations", opening: "station-toggle-Grill")
        toggleOn("station-toggle-Grill")
        tap("sheet-confirm")
        let invitationCode = readOneTimeCode()
        capture("08-invitation-code")
        tap("code-done")
        waitUntil("the code closes", timeout: 20) { !self.element("one-time-code").exists }
        goBack()
        waitForSetup(api, nextStep: "test_ticket")

        // A first ticket. It travels from the Simulated POS through the normal intake path.
        reveal("setup-test", "the test-ticket step")
        tap("setup-test", opening: "test-ticket-waiting")
        XCTAssertEqual(try (api.get("/orders")["orders"] as? [[String: Any]])?.count, 0, "No ticket has reached this kitchen yet")
        tap("send-test-ticket")
        waitFor(element("test-ticket-arrived"), "the screen saying the test ticket arrived", timeout: 90)
        let orders = try (api.get("/orders")["orders"] as? [[String: Any]]) ?? []
        XCTAssertEqual(orders.count, 1, "Exactly one test ticket was sent")
        let testTicket = try XCTUnwrap(orders.first?["displayReference"] as? String, "The test ticket has a number")
        XCTAssertEqual(try api.get("/setup")["kitchenLive"] as? Bool, true, "With a first ticket, the kitchen part of setup is done")
        capture("09-test-ticket")
        goBack()
        waitForSetup(api, nextStep: "recipes")

        // Part 2, stock. A recipe for a best seller, with its ingredient created inside the editor.
        reveal("setup-recipes", "the recipes step")
        tap("setup-recipes", opening: "coverage-summary")
        XCTAssertEqual(element("coverage-summary").label, "0 of 6 dishes track stock")
        reveal("menu-Burger", "Burger among the dishes without a recipe")
        tap("menu-Burger", opening: "menu-write-recipe")
        tap("menu-write-recipe", opening: "recipe-name")
        if !element("component-ingredient").exists { tap("add-component") }
        tap("component-new")
        type("Ground beef", into: "new-ingredient-name")
        tap("new-ingredient-create")
        waitUntil("the new ingredient exists on the server", timeout: 30) {
            ((try? api.get("/inventory"))?["ingredients"] as? [[String: Any]])?.contains { $0["name"] as? String == "Ground beef" } == true
        }
        waitUntil("the create form closes", timeout: 20) { !self.element("new-ingredient-create").exists }
        type("0.15", into: "component-amount")
        capture("10-recipe-with-new-ingredient")
        app.buttons["Publish"].firstMatch.tap()
        // Back on the dish, which has its recipe already. Nothing else was changed, so it is only closed.
        waitUntil("the recipe is published", timeout: 40) { !self.element("recipe-name").exists && self.element("menu-write-recipe").label.contains("Edit recipe") }
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the dish closes", timeout: 20) { !self.element("menu-write-recipe").exists }
        waitUntil("Burger is counted as tracking stock", timeout: 30) { self.element("coverage-summary").label == "1 of 6 dishes tracks stock" }
        XCTAssertFalse(element("menu-Burger").exists, "Burger has left the dishes without a recipe")
        let menuItems = try (api.get("/menu")["items"] as? [[String: Any]]) ?? []
        let burger = try XCTUnwrap(menuItems.first { $0["name"] as? String == "Burger" }, "Burger is on the imported menu")
        XCTAssertEqual(burger["recipeName"] as? String, "Burger", "The recipe written for Burger is linked to it")
        XCTAssertEqual(Set((burger["stationIds"] as? [String]) ?? []).count, 2, "Linking a recipe leaves the routing alone")
        XCTAssertEqual(Decimal(string: try api.stock("Ground beef").onHand), 0, "A new ingredient starts at nothing until it is counted")
        goBack()
        waitForSetup(api, nextStep: "opening_count")

        // The opening count: one list, what is on the shelf.
        try api.command("inventory.createIngredient", ["name": "Salt", "baseUnit": "kg"])
        reveal("setup-count", "the opening-count step")
        tap("setup-count", opening: "opening-Ground beef")
        type("5", into: "opening-Ground beef")
        // An amount that is no number says so on its own line, by name under the list, and is one tap away.
        type("2.5.5", into: "opening-Salt")
        waitFor(element("opening-problem-Salt"), "what is wrong, beside Salt", timeout: 10)
        XCTAssertFalse(element("opening-problem-Ground beef").exists, "The good amount is not marked")
        XCTAssertTrue(waitFor(element("opening-problems"), "which amount is wrong, under the list").label.contains("Salt"))
        reveal("opening-save", "Save")
        XCTAssertFalse(app.buttons["opening-save"].firstMatch.isEnabled, "Nothing is saved while an amount cannot be read")
        capture("11-opening-count-problem")
        reveal("opening-go", "the way to it")
        tap("opening-go")
        waitUntil("the field is ready to type in", timeout: 15) { self.app.keyboards.firstMatch.exists }
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
        waitUntil("the empty line is not marked", timeout: 10) { !self.element("opening-problem-Salt").exists && !self.element("opening-problems").exists }
        app.typeText("3")
        XCTAssertEqual(element("opening-Ground beef").value as? String, "5", "The other amount is as it was typed")
        capture("11-opening-count")
        tap("opening-save")
        waitUntil("the opening count is on the books", timeout: 30) { Decimal(string: (try? api.stock("Ground beef").onHand) ?? "") == 5 }
        XCTAssertEqual(Decimal(string: try api.stock("Salt").onHand), 3, "The corrected amount is the one that was saved")
        goBack()
        waitUntil("setup is complete on the server", timeout: 30) { (try? api.setupComplete()) == true }
        capture("12-setup-complete")

        // The owner signs out; the cook accepts the invitation and this simulator becomes a second
        // Grill screen (pairing codes last 15 minutes, so this one is made now).
        let pairingCode = try api.pairingCode(label: "Grill phone", mode: "station", stationIds: [try XCTUnwrap(stationIds["Grill"])])
        goBack()
        openMyAccount()
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        confirmDialog("Sign out")
        waitFor(element("signin-submit"), "the sign-in screen after signing out", timeout: 40)

        openInvitation(invitationCode)
        type("casey-cooks-2026", into: "invite-password")
        type("2468", into: "invite-pin")
        tap("invite-submit")
        waitFor(element("invitation-accepted"), "the invitation confirmation", timeout: 40)
        capture("13-invitation-accepted")
        goBack()
        goBack()

        pair(code: pairingCode)
        waitFor(element("staff-\(cookName)"), "the cook on the paired device", timeout: 40)
        capture("14-paired-device-locked")
        unlock((name: cookName, pin: "2468"))
        waitFor(element("lock-device"), "the Grill board", timeout: 40)
        waitFor(element("ticket-\(testTicket)"), "the test ticket on the Grill screen", timeout: 40)
        capture("15-station-with-test-ticket")

        // A wrong PIN is refused with a plain message and no access.
        lockDevice()
        tap("staff-\(cookName)")
        // The keys count what was typed, take it back, and never say which digits they are.
        enterPin("123")
        let dots = element("unlock-pin")
        XCTAssertFalse(element("unlock-submit").isEnabled, "Three digits are not a PIN")
        tap("pin-delete")
        waitUntil("the last digit is gone", timeout: 5) { self.pinCount(dots) == 2 }
        tap("pin-clear")
        waitUntil("all digits are gone", timeout: 5) { self.pinCount(dots) == 0 }
        enterPin("0000")
        pressUnlock()
        waitFor(element("unlock-error"), "the wrong-PIN message", timeout: 20)
        XCTAssertEqual(pinCount(dots), 0, "A wrong PIN is cleared for the next try")
        capture("16-wrong-pin")
        XCTAssertFalse(element("lock-device").exists, "A wrong PIN must not unlock the device")
    }

    /// Sends one menu category to its stations, with the button beside its name in Menu.
    private func route(_ category: String, to stations: [String], file: StaticString = #filePath, line: UInt = #line) {
        reveal("category-\(category)", "the \(category) category", file: file, line: line)
        tap("category-\(category)", opening: "category-station-\(stations[0])", file: file, line: line)
        for station in stations { toggleOn("category-station-\(station)", file: file, line: line) }
        tap("sheet-confirm", file: file, line: line)
        waitUntil("the \(category) sheet closes", timeout: 30, file: file, line: line) { !self.element("sheet-confirm").exists }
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

/// Repeatable on a large phone or tablet with the isolated synthetic acceptance fixtures.
/// No code, PIN or user-entered secret is attached as test evidence.
final class OwnerFormTests: RelayUITestCase {
    private func openSetup(_ area: String, spanish: Bool = false) {
        launch(reset: true, extraArguments: spanish ? ["-AppleLanguages", "(es)", "-AppleLocale", "es_PR"] : [])
        waitForFirstScreen()
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)
        openTab(spanish ? "Ajustes" : "Setup")
        scroll(to: element(area), area)
        tap(area)
    }

    func testInvitationGuidanceFollowsFocusAndRole() {
        openSetup("more-team")
        waitFor(element("member-\(Fixtures.owner.name)"), "the team", timeout: 30)
        scroll(to: element("invite-person"), "Invite someone")
        tap("invite-person", opening: "invite-name")
        let confirm = sheetConfirmation
        waitFor(element("invite-name-help"), "name guidance")
        XCTAssertTrue(element("invite-email-help").exists)
        XCTAssertFalse(confirm.isEnabled)
        type("Alex Rivera", into: "invite-name")
        element("invite-name").typeText("\n")
        let email = element("invite-email")
        waitUntil("Next moves the cursor to Email") { email.value(forKey: "hasKeyboardFocus") as? Bool == true }
        email.typeText("alex\(Int(Date().timeIntervalSince1970))")
        XCTAssertFalse(element("invite-name-help").exists)
        XCTAssertTrue(element("invite-email-help").exists)
        XCTAssertFalse(confirm.isEnabled)
        email.typeText("@relay.example.test")
        waitUntil("correcting the email enables Create code") { !self.element("invite-email-help").exists && confirm.isEnabled }

        // The role is enough for nearly everyone: what it allows waits behind one row.
        XCTAssertFalse(app.switches["permission-kitchen.work"].exists)
        scroll(to: element("invite-choices"), "Change what they can do")
        tap("invite-choices")
        let permission = app.switches["permission-kitchen.work"].firstMatch
        scroll(to: permission, "kitchen permission")
        XCTAssertEqual(permission.value as? String, "1")
        permission.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        waitFor(element("invite-permissions-help"), "guidance when no permissions remain")
        XCTAssertFalse(confirm.isEnabled)
        scroll(to: element("invite-role"), "Role", direction: .down)
        choose("Pass", in: "invite-role")
        waitUntil("another role brings its own permissions back") { !self.element("invite-permissions-help").exists && confirm.isEnabled }
        choose("Cook", in: "invite-role")
        waitUntil("kitchen defaults return") { (permission.value as? String) == "1" && confirm.isEnabled }
        tap("sheet-confirm")
        waitFor(element("one-time-code"), "the invitation is created without email")
        tap("code-done")
    }

    /// Support is rare, so it stands apart from the team, and asks why.
    func testSupportAccessAsksForAReason() {
        openSetup("more-more")
        scroll(to: element("more-support"), "Support access")
        tap("more-support", opening: "give-support")
        tap("give-support", opening: "invite-name")
        let confirm = sheetConfirmation
        XCTAssertFalse(element("invite-role").exists, "There is no role to choose here")
        type("Sam Support", into: "invite-name")
        type("sam\(Int(Date().timeIntervalSince1970))@relay.example.test", into: "invite-email")
        waitFor(element("invite-reason-help"), "temporary access guidance")
        XCTAssertFalse(confirm.isEnabled)
        scroll(to: element("invite-reason"), "the reason")
        type("12", into: "invite-reason")
        let reason = element("invite-reason")
        for suffix in ["", "3", "456789"] {
            if !suffix.isEmpty { reason.typeText(suffix) }
            XCTAssertTrue(element("invite-reason-help").exists)
            XCTAssertFalse(confirm.isEnabled)
        }
        reason.typeText("0")
        waitUntil("a ten-character reason is valid") { !self.element("invite-reason-help").exists && confirm.isEnabled }
        tap("sheet-confirm")
        waitFor(element("one-time-code"), "the code for support")
        tap("code-done")
    }

    func testBothPinFieldsKeepTheirNames() {
        openSetup("my-account")
        tap("my-pin", opening: "pin-field")
        type("5182", into: "pin-field")
        type("5182", into: "pin-again")
        XCTAssertEqual(element("pin-field").label, "New PIN (4 to 8 digits)")
        XCTAssertEqual(element("pin-again").label, "New PIN again")
    }

    func testSpanishPairingAndRotation() {
        openSetup("more-team", spanish: true)
        waitFor(element("member-\(Fixtures.owner.name)"), "the team", timeout: 30)
        scroll(to: element("pair-device"), "a kitchen screen")
        tap("pair-device", opening: "screen-Grill")
        waitFor(app.navigationBars["Agregar una pantalla de cocina"], "the title in Spanish")
        tap("screen-several", opening: "screen-several-create")
        let create = app.buttons["screen-several-create"].firstMatch
        XCTAssertEqual(create.label, "Crear código")
        XCTAssertFalse(create.isEnabled)
        capture("pairing-portrait")
        if app.frame.width > 600 {
            XCUIDevice.shared.orientation = .landscapeLeft
            defer { XCUIDevice.shared.orientation = .portrait }
            waitUntil("the iPad rotates to landscape") { self.app.frame.width > self.app.frame.height }
            XCTAssertTrue(element("screen-several-create").exists, "What was opened stays open")
            capture("pairing-landscape")
        }
        toggleOn("station-toggle-Grill")
        XCTAssertTrue(create.isEnabled)
    }

    func testStationMenuHitArea() {
        openSetup("more-menu")
        scroll(to: element("menu-stations"), "Stations at the end of Menu", maxSwipes: 20)
        tap("menu-stations", opening: "add-station")
        scroll(to: element("station-options-Grill"), "Grill options")
        expectTarget("station-options-Grill")
    }
}

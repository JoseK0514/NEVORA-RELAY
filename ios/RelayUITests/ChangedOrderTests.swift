import XCTest

/// What a cook and the pass see when the POS changes an order that is already cooking, or gone: an
/// allergy that came late, a dish kept as it was made, and a replacement for a change after hand off.
final class ChangedOrderTests: RelayUITestCase {
    func testAnAllergyThatComesAfterStart() throws { try follow(note: "PEANUT ALLERGY", later: "No shellfish", arguments: []) }

    func testAnAllergyThatComesAfterStartInSpanish() throws {
        try follow(note: "ALERGIA AL MANÍ", later: "Sin mariscos", arguments: ["-AppleLanguages", "(es)", "-AppleLocale", "es_PR"])
    }

    private func follow(note: String, later: String, arguments: [String]) throws {
        let api = try OwnerAPI()
        let ticket = String(format: "5%03d", Int(Date().timeIntervalSince1970) % 1000)
        let order = try api.posSendTicket(ticket: ticket, table: "6", items: [["catalogId": "itm_fries", "qty": "1", "hold": "NONE", "mods": []]])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        let fry = try XCTUnwrap(api.stations()["Fry"])
        try letThePassSendReplacements(api)

        // The cook has started when the allergy comes.
        launch(reset: true, extraArguments: arguments)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: try api.pairingCode(label: "Fry \(ticket)", mode: "station", stationIds: [fry]))
        unlock(Fixtures.fryer)
        press(reveal("start-\(ticket)-1", "Start", timeout: 90))
        waitFor(element("ready-\(ticket)-1"), "the fries cooking", timeout: 40)
        try api.posAction(order, ["action": "set_note", "uid": "li_1", "note": note])
        let row = element("each-\(ticket)-1")
        waitUntil("the cook sees the allergy on the dish", timeout: 60) { row.exists && row.label.contains(note) }
        // Other tickets may be waiting too, such as the replacement that an earlier test sent.
        let toMake = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'total-' AND label CONTAINS %@", note))
        waitUntil("the allergy is in what is still to make") { toMake.count > 0 }
        capture("changed-01-cook")

        // The pass decides. Kept as made, the dish still says that it was made before.
        launch(reset: true, extraArguments: arguments)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: try api.pairingCode(label: "Pass \(ticket)", mode: "expediter"))
        unlock(Fixtures.expediter)
        waitFor(reveal("change-\(ticket)", "the change at the pass", timeout: 60), "the change at the pass")
        capture("changed-02-pass")
        tap("decision-retain-\(ticket)", opening: "reason-field")
        capture("changed-03-decision")
        type("Guest was asked", into: "reason-field")
        tap("sheet-confirm")
        waitUntil("the change is decided", timeout: 40) { !self.element("change-\(ticket)").exists }
        XCTAssertTrue(row.label.contains(note), "A dish kept as made still names the allergy, saw “\(row.label)”")
        capture("changed-04-kept-as-made")

        // Handed off, and then the guest names another allergy and orders the same dish once more.
        try api.cookFirstPortion(orderReference: ticket, station: "Fry", staff: Fixtures.fryer, steps: ["kitchen.readyTask"])
        let handoff = element("handoff-\(ticket)")
        waitUntil("the ticket can be handed off", timeout: 60) { handoff.exists && handoff.isEnabled }
        press(handoff)
        waitUntil("the order is handed off", timeout: 40) { ((try? api.order(reference: ticket)?["handoffs"] as? [[String: Any]])?.count ?? 0) == 1 }
        try api.posAction(order, ["action": "set_note", "uid": "li_1", "note": later])
        try api.posAction(order, ["action": "add_item", "item": ["catalogId": "itm_fries", "qty": "1", "hold": "NONE", "mods": []] as [String: Any]])
        let replace = "decision-open_replacement_run-\(ticket)"
        let change = reveal("change-\(ticket)", "the change after hand off", timeout: 60)
        waitUntil("the change names the allergy and the button is there", timeout: 40) { change.exists && self.element(replace).exists }
        waitUntil("both changes are on the ticket", timeout: 40) {
            let lines = self.app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS '1 '", later))
            return lines.count > 0
        }
        capture("changed-05-after-hand-off")

        // The button that always failed: it opens the replacement, and sending that answers the change.
        tap(replace, opening: "replacement-qty-Fries")
        capture("changed-06-replacement")
        let confirm = element("sheet-confirm")
        let more = app.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'Increment'")).firstMatch
        if more.waitForExistence(timeout: 5) {
            more.tap()
        } else {
            element("replacement-qty-Fries").coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        }
        type("Allergy", into: "reason-field")
        waitUntil("one replacement is chosen", timeout: 10) { confirm.isEnabled }
        capture("changed-07-replacement-chosen")
        tap("sheet-confirm")
        waitUntil("the kitchen has the replacement and nothing is left to decide", timeout: 60) {
            ((try? api.order(reference: ticket)?["runs"] as? [[String: Any]])?.count ?? 0) == 2 && !self.element("change-\(ticket)").exists
        }
        capture("changed-08-replacement-sent")
    }

    /// Sending a replacement from the pass is a permission of its own, which an owner gives. It is
    /// taken back after the test, so the tests that follow find the person as they were.
    private func letThePassSendReplacements(_ api: OwnerAPI) throws {
        let members = (try api.get("/team")["members"] as? [[String: Any]]) ?? []
        let eli = try XCTUnwrap(members.first { $0["displayName"] as? String == Fixtures.expediter.name })
        let id = try XCTUnwrap(eli["membershipId"] as? String)
        let before = try XCTUnwrap(eli["permissions"] as? [String])
        guard !before.contains("kitchen.remake") else { return }
        try api.command("access.updateGrant", ["membershipId": id, "permissions": before + ["kitchen.remake"]])
        addTeardownBlock { try api.command("access.updateGrant", ["membershipId": id, "permissions": before]) }
    }

    /// The two owner's sheets that said too little: closing the problem of a dish without a station, and a new ingredient.
    func testTheOwnersSheetsSayWhatTheyAskFor() throws {
        let api = try OwnerAPI()
        let special = try XCTUnwrap((api.get("/menu")["items"] as? [[String: Any]])?.first { $0["name"] as? String == "Chef special" }?["id"] as? String)
        try api.command("config.mapMenuItem", ["menuItemId": special, "stationIds": [String]()])
        let ticket = String(format: "4%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "2", items: [["catalogId": "itm_special", "qty": "1", "hold": "NONE", "mods": [[String: String]]()]])
        waitUntil("the order without a station arrives", timeout: 40) { (try? api.order(reference: ticket)) != nil }

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn()
        waitFor(element("today-completed"), "Today", timeout: 60)
        openTab("Setup")
        scroll(to: element("more-exceptions"), "Exceptions")
        tap("more-exceptions")
        waitFor(element("fix-UNROUTED_ITEM"), "the dish without a station", timeout: 40)
        reveal("resolve-exception", "Resolve")
        tap("resolve-exception", opening: "resolution-note")
        waitFor(element("resolution-effect"), "what closing it does")
        XCTAssertFalse(app.buttons["Fixed the cause"].exists || app.staticTexts["Fixed the cause"].exists, "It can't be closed as fixed while the dish is stuck")
        capture("changed-09-close-a-problem")
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the sheet closes", timeout: 20) { !self.element("sheet-confirm").exists }

        openTab("Inventory")
        tap("add-ingredient", opening: "ingredient-opening")
        capture("changed-10-new-ingredient")
        type("12", into: "ingredient-opening")
        type("3", into: "ingredient-threshold")
        capture("changed-11-new-ingredient-filled-in")
        app.buttons["Cancel"].firstMatch.tap()
    }
}

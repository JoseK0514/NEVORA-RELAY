import XCTest

/// The work of a day when something does not go as planned: a list that cannot be read, tickets that
/// are old, an answer that gets lost, a busy board, a restore. And the size of what a finger must hit.
///
/// Requests fail through the test conductor's proxy (see `Faults`), so the app under test is the real
/// one, with nothing in it that knows of the test.
final class DailyWorkUITests: RelayUITestCase {
    private let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    private let spanish = ["-AppleLanguages", "(es)", "-AppleLocale", "es_PR"]

    override func setUp() {
        super.setUp()
        // One run reports every size that is too small, not only the first.
        continueAfterFailure = true
        addTeardownBlock { try? Faults.clear() }
    }

    /// The button itself: what carries the identifier in a bar can be a wrapper that is always enabled.
    private func button(_ identifier: String) -> XCUIElement {
        app.buttons.matching(identifier: identifier).firstMatch
    }

    /// As a finger does it: down, and held for a moment. A flick only bounces the list. The list is
    /// brought to its top first, which the pull starts from.
    private func pullToRefresh() {
        for _ in 0 ..< 3 { app.swipeDown() }
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.3))
        from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.88)), withVelocity: .slow, thenHoldForDuration: 0.6)
    }

    // MARK: The station

    func testAStationOnABadConnection() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let base = Int(Date().timeIntervalSince1970) % 100
        let busy = (0 ..< 6).map { String(format: "3%d%02d", $0, base) }
        let single = String(format: "37%02d", base)
        for (index, ticket) in busy.enumerated() {
            var line: [String: Any] = ["catalogId": "itm_burger", "qty": "2", "hold": "NONE", "mods": [["id": "mod_cheese"]]]
            if index == 0 { line["note"] = "PEANUT ALLERGY, clean board" }
            if index == 1 { line["note"] = "No peanuts" }
            // Eaten here, to go, delivered: a cook tells them apart before anything else.
            let more: [String: Any] = index == 1 ? ["channel": "TAKEOUT", "pickupName": "María Fernanda"] : index == 2 ? ["channel": "DELIVERY"] : [:]
            _ = try api.posSendTicket(ticket: ticket, table: index == 0 ? "1" : "", items: [line], more: more)
        }
        _ = try api.posSendTicket(ticket: single, table: "9", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
        waitUntil("the last ticket reaches the kitchen", timeout: 60) { (try? api.order(reference: single)) != nil }
        let code = try api.pairingCode(label: "Daily work \(single)", mode: "station", stationIds: [try XCTUnwrap(api.stations()["Grill"])])

        launch(reset: true, throughProxy: true, timeZone: "America/New_York")
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        tap("staff-\(Fixtures.grill.name)", timeout: 40)
        waitFor(element("pin-clear"), "the PIN keys")
        for key in ["pin-key-1", "pin-clear", "pin-delete", "unlock-submit"] { expectTarget(key) }
        enterPin(Fixtures.grill.pin)
        pressUnlock()

        // Which station this is comes first, and the name under it is there in full with one tap.
        let who = waitFor(element("who-is-here"), "the station and the name in the bar", timeout: 60)
        XCTAssertEqual(who.label, "Grill, \(Fixtures.grill.name)")
        expectTarget("who-is-here")
        reveal("start-group-\(busy[0])-1", "the first ticket")
        capture("work-01-station")
        press(who)
        XCTAssertEqual(waitFor(element("who-full-name"), "the full name", timeout: 10).label, Fixtures.grill.name)
        capture("work-02-who-is-here")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
        waitUntil("the name closes", timeout: 10) { !self.element("who-full-name").exists }

        // A row that was opened is still open after the ticket was out of sight, and nothing jumped.
        expectTarget("start-group-\(busy[0])-1")
        // A dish with an allergy and a short one have their button in the same place, as wide as the ticket.
        let first = (step: element("start-group-\(busy[0])-1").frame, ticket: element("ticket-\(busy[0])").frame)
        XCTAssertEqual(first.step.midX, first.ticket.midX, accuracy: 1, "The button is in the middle of the ticket")
        XCTAssertGreaterThan(first.step.width, first.ticket.width - 40, "The button is as wide as the ticket")
        expectTarget("each-\(busy[0])-1")
        expectTarget("total-0")
        scroll(to: element("each-\(busy[0])-1"), "the first ticket's row", direction: .down)
        press(element("each-\(busy[0])-1"))
        waitFor(element("start-\(busy[0])-1"), "the first portion by itself", timeout: 10)
        expectTarget("start-\(busy[0])-1")
        capture("work-03-row-open")
        for _ in 0 ..< 4 { app.swipeUp() }
        XCTAssertFalse(element("each-\(busy[0])-1").exists && element("each-\(busy[0])-1").isHittable, "The first ticket is out of sight")
        capture("work-04-scrolled")
        try expectReadable("who-is-here", "The station and the name over a scrolled board")
        for _ in 0 ..< 7 { app.swipeDown() }
        // The top of the board now; tickets of earlier tests may stand before this one.
        let row = element("each-\(busy[0])-1")
        scroll(to: row, "the first ticket again", maxSwipes: 12)
        XCTAssertEqual(row.value as? String, "Expanded", "The row that was opened is still open")
        waitFor(element("start-\(busy[0])-1"), "its portions", timeout: 5)
        Thread.sleep(forTimeInterval: 2)
        let place = row.frame
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(row.frame.minY, place.minY, accuracy: 1, "Nothing moves while nobody touches the board")
        press(row)
        waitUntil("the row closes", timeout: 10) { (row.value as? String) == "Collapsed" }

        // The tickets cannot be read again: they stay, and the screen says how old they are.
        for _ in 0 ..< 7 { app.swipeDown() }
        try Faults.set(.refuse, "GET .*/board")
        let notice = element("refresh-banner")
        for _ in 0 ..< 4 where !notice.exists {
            pullToRefresh()
            _ = notice.waitForExistence(timeout: 10)
        }
        waitFor(notice, "the notice that the tickets could not be refreshed", timeout: 10)
        XCTAssertTrue(notice.label.contains("couldn’t be refreshed") && notice.label.contains("last updated at"), "saw “\(notice.label)”")
        XCTAssertFalse(element("connection-banner").exists, "The connection itself is not what failed")
        // The board is at its top now, and tickets of earlier tests may stand before this one.
        scroll(to: element("start-group-\(busy[0])-1"), "the last known tickets, which stay", maxSwipes: 12)
        XCTAssertTrue(notice.exists, "The notice stays over a board that is scrolled")
        capture("work-05-not-refreshed")
        // Retry while the tickets still cannot be read leaves the notice where it is. Once they can,
        // the board asks again by itself, so there may be nothing left to press.
        notice.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        Thread.sleep(forTimeInterval: 2)
        XCTAssertTrue(notice.exists, "Nothing was read yet")
        try Faults.clear()
        waitUntil("the notice goes by itself once the tickets were read", timeout: 40) { !notice.exists }

        // The answer to a Start gets lost. The app does not say that it was not sent, and the ticket
        // shows what became of it.
        let start = element("start-\(single)-1")
        scroll(to: start, "Start of the single burger", maxSwipes: 20)
        try Faults.set(.lose, "/commands")
        press(start)
        let alert = app.alerts["We can’t tell if this was saved"]
        waitFor(alert, "that nobody knows whether it was saved", timeout: 60)
        capture("work-06-answer-lost")
        try Faults.clear()
        alert.buttons.firstMatch.tap()
        waitFor(element("ready-\(single)-1"), "the burger that was started after all", timeout: 40)
        XCTAssertEqual(try api.task(orderReference: single, station: "Grill")["state"] as? String, "preparing")
        expectTarget("ready-\(single)-1")

        // One of two went wrong: the words say that it is about one. The ticket beside the last one is in sight.
        // While the Start is being sent, neither the button nor the ticket changes its size.
        let both = element("start-group-\(busy[5])-1"), card = element("ticket-\(busy[5])")
        scroll(to: both, "Start of both burgers", maxSwipes: 20)
        Thread.sleep(forTimeInterval: 1)
        let before = (button: both.frame, ticket: card.frame)
        try Faults.set(.hold, "POST .*/commands")
        press(both)
        waitUntil("the button shows that it is being sent", timeout: 10) { both.value as? String == "Sending…" }
        // The first of the two is started and the board has read it. The row stays one row until both are.
        waitUntil("the server started the first one", timeout: 20) {
            (try? api.task(orderReference: busy[5], station: "Grill")["state"] as? String) == "preparing"
        }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(both.exists, "Both burgers are still one row")
        let sending = (button: try both.snapshot().frame, ticket: try card.snapshot().frame)
        capture("work-07a-being-sent")
        XCTAssertEqual(sending.button.width, before.button.width, accuracy: 1, "The button keeps its width")
        XCTAssertEqual(sending.button.height, before.button.height, accuracy: 1, "The button keeps its height")
        XCTAssertEqual(sending.button.minX, before.button.minX, accuracy: 1, "The button keeps its place")
        XCTAssertEqual(sending.ticket.height, before.ticket.height, accuracy: 1, "The ticket keeps its height")
        try Faults.clear()
        waitFor(element("ready-group-\(busy[5])-1"), "both cooking", timeout: 40)
        press(element("each-\(busy[5])-1"))
        let mistake = reveal("mistake-\(busy[5])-1", "Report a mistake")
        XCTAssertEqual(mistake.label, "Report a mistake with one")
        expectTarget("mistake-\(busy[5])-1")
        capture("work-07-mistake-with-one")

        // The same board at the largest text size, then in Spanish. The cook is still the one at work.
        app.terminate()
        launch(reset: false, extraArguments: largest, throughProxy: true)
        waitFor(element("who-is-here"), "the station at the largest text size", timeout: 120)
        scroll(to: element("each-\(busy[0])-1"), "the ticket with an allergy", maxSwipes: 25)
        capture("work-08-largest-text")
        app.swipeUp(velocity: .slow)
        capture("work-09-largest-text-below")
        app.terminate()
        launch(reset: false, extraArguments: spanish, throughProxy: true)
        waitFor(element("who-is-here"), "the station in Spanish", timeout: 120)
        scroll(to: element("each-\(busy[0])-1"), "the ticket with an allergy, in Spanish", maxSwipes: 20)
        capture("work-10-spanish")
        for _ in 0 ..< 7 { app.swipeDown() }
        try Faults.set(.refuse, "GET .*/board")
        for _ in 0 ..< 4 where !notice.exists {
            pullToRefresh()
            _ = notice.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(waitFor(notice, "the notice in Spanish", timeout: 10).label.contains("No se pudieron actualizar"), "saw “\(notice.label)”")
        capture("work-11-spanish-not-refreshed")
        try Faults.clear()
    }

    // MARK: Recipes and stock

    func testAListThatCouldNotBeReadNeverLosesARecipe() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let mark = Int(Date().timeIntervalSince1970) % 1000
        for name in ["Apple", "Basil", "Jalapeño", "Yeast"] {
            try api.command("inventory.createIngredient", ["name": "\(name) \(mark)", "baseUnit": "kg"])
        }
        func soda() throws -> [String: Any] {
            try XCTUnwrap((api.get("/menu")["items"] as? [[String: Any]])?.first { $0["name"] as? String == "Soda" })
        }
        let recipe = try XCTUnwrap(soda()["recipeId"] as? String, "Soda has a recipe")
        launch(reset: true, throughProxy: true, timeZone: "America/New_York")
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)

        // The recipes cannot be read: the sheet says so, keeps the recipe, and still saves the rest.
        try Faults.set(.refuse, "GET .*/recipes$")
        openTab("Setup")
        scroll(to: element("more-menu"), "Menu")
        tap("more-menu")
        scroll(to: element("menu-Soda"), "Soda on the menu")
        tap("menu-Soda", opening: "menu-recipe")
        XCTAssertTrue(waitFor(element("menu-recipes-error"), "why the recipes are missing", timeout: 30).label.contains("stays as it is"))
        XCTAssertFalse(button("menu-recipe").isEnabled, "There is nothing to choose from yet")
        capture("work-20-recipes-not-loaded")
        toggleOn("menu-station-Fry")
        tap("sheet-confirm")
        waitUntil("the sheet closes", timeout: 30) { !self.element("sheet-confirm").exists }
        waitUntil("the stations were saved", timeout: 20) { ((try? soda()["stationIds"]) as? [String])?.count == 2 }
        XCTAssertEqual(try soda()["recipeId"] as? String, recipe, "Saving kept the recipe")

        // Tried again with the connection back, there is a choice, and leaving it alone keeps it too.
        tap("menu-Soda", opening: "menu-recipes-retry")
        try Faults.clear()
        tap("menu-recipes-retry")
        waitUntil("the recipes are here", timeout: 30) { !self.element("menu-recipes-error").exists && self.button("menu-recipe").isEnabled }
        capture("work-21-recipes-loaded")
        tap("sheet-confirm")
        waitUntil("the sheet closes", timeout: 30) { !self.element("sheet-confirm").exists }
        XCTAssertEqual(try soda()["recipeId"] as? String, recipe)

        // A recipe's versions that cannot be read are not "no versions".
        scroll(to: element("menu-all-recipes"), "All recipes at the end of Menu", maxSwipes: 20)
        tap("menu-all-recipes")
        try Faults.set(.refuse, "GET .*/versions$")
        tap("recipe-Fries", timeout: 40)
        scroll(to: element("recipe-versions-error"), "that the versions could not be loaded")
        capture("work-22-versions-not-loaded")
        try Faults.clear()
        scroll(to: element("recipe-versions-retry"), "Try again")
        tap("recipe-versions-retry")
        // The version in use stands there from the start, so what says that they were read is the notice leaving.
        waitUntil("the versions were read", timeout: 30) { !self.element("recipe-versions-error").exists }
        waitFor(app.staticTexts["Version 1"], "the versions", timeout: 30)
        XCTAssertFalse(element("recipe-versions-error").exists)
        capture("work-23-versions")
        goBack()

        // A long list of ingredients is searched, accents or not, and Publish says what is missing.
        tap("add-recipe", opening: "recipe-name")
        type("Test sauce \(mark)", into: "recipe-name")
        app.swipeUp(velocity: .slow)
        let gap = reveal("recipe-gap", "what is still missing")
        capture("work-24-publish-gap")
        XCTAssertTrue(gap.label.contains("ingredient"), "saw “\(gap.label)”")
        XCTAssertFalse(button("sheet-confirm").isEnabled)
        scroll(to: element("component-ingredient"), "the ingredient to choose", direction: .down)
        tap("component-ingredient")
        let search = waitFor(app.searchFields.firstMatch, "the search over the ingredients", timeout: 20)
        search.tap()
        search.typeText("jalapeno")
        let found = waitFor(element("choose-Jalapeño \(mark)"), "the ingredient, found without its accent", timeout: 10)
        XCTAssertFalse(element("choose-Apple \(mark)").exists)
        capture("work-25-ingredient-search")
        press(found)
        waitUntil("the ingredient is chosen", timeout: 10) { self.element("component-ingredient").label.contains("Jalapeño") }
        waitUntil("the amount is what is missing now", timeout: 10) { self.element("recipe-gap").label.contains("amount") }
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the recipe closes", timeout: 20) { !self.element("recipe-name").exists }
        goBack()
        goBack()
        openTab("Inventory")

        // Adding stock says what it does; another name keeps the ingredient.
        let apple = element("ingredient-Apple \(mark)")
        scroll(to: apple, "the ingredient")
        press(apple)
        tap("action-receive", timeout: 30)
        XCTAssertTrue(waitFor(element("stock-effect"), "what adding does", timeout: 10).label.contains("Added to what is on hand now"))
        capture("work-26-add-stock")
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the sheet closes", timeout: 20) { !self.element("sheet-confirm").exists }
        scroll(to: element("ingredient-details"), "Details on the ingredient")
        tap("ingredient-details")
        scroll(to: element("action-rename"), "Rename")
        tap("action-rename", opening: "rename-ingredient")
        type(" red", into: "rename-ingredient")
        capture("work-27-rename")
        tap("sheet-confirm")
        waitUntil("the server has the new name", timeout: 30) {
            (((try? api.get("/inventory"))?["ingredients"] as? [[String: Any]]) ?? []).contains { ($0["name"] as? String)?.contains("red") == true }
        }
    }

    /// A page opens with what the list knew of it. What the server adds later goes in its place, and
    /// nothing a finger is about to touch moves. The answer is held back until the page was measured.
    func testAPageOpensCompleteAndNothingMoves() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        launch(reset: true, throughProxy: true, timeZone: "America/New_York")
        waitForFirstScreen("signin-submit", "the sign-in screen")
        // With an earlier version of the Fries recipe, which only the held answer knows about.
        let api = try OwnerAPI()
        let recipes = try XCTUnwrap(api.get("/recipes")["recipes"] as? [[String: Any]])
        let fries = try XCTUnwrap(recipes.first { $0["name"] as? String == "Fries" })
        let uses = try XCTUnwrap(fries["components"] as? [[String: Any]])
        XCTAssertEqual((fries["modifierRules"] as? [Any])?.count, 0, "Publishing it again as it is needs no modifiers")
        try api.command("config.publishRecipe", [
            "recipeId": try XCTUnwrap(fries["id"] as? String), "name": "Fries",
            "components": uses.map { ["ingredientId": $0["ingredientId"] ?? "", "quantity": $0["enteredQuantity"] ?? "", "unit": $0["enteredUnit"] ?? ""] },
        ])
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)

        openTab("Inventory")
        scroll(to: element("ingredient-Burger buns"), "Burger buns in the list")
        try assertStill(["action-receive", "action-count", "ingredient-details"], "An ingredient", until: "stock-today", holding: "GET .*/inventory/[^/?]+[?]") {
            self.tap("ingredient-Burger buns", opening: "action-count")
        }
        capture("work-28-ingredient-opened")
        goBack()

        // A real timeout must remove the temporary Usage row. Compare the gap between two
        // controls so that the Retry banner moving the whole list cannot satisfy the check.
        try Faults.set(.hold, "GET .*/inventory/[^/?]+[?]")
        addTeardownBlock { try Faults.clear() }
        scroll(to: element("ingredient-Ground beef"), "Ground beef", direction: .down)
        tap("ingredient-Ground beef", opening: "action-count")
        let retry = app.buttons["Retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 30))
        XCTAssertFalse(element("stock-today").exists)
        func gap() throws -> CGFloat {
            let frame = places(["action-count", "ingredient-details"])
            return try XCTUnwrap(frame["ingredient-details"]).minY - XCTUnwrap(frame["action-count"]).maxY
        }
        let missing = try gap()
        try Faults.clear()
        retry.tap()
        waitFor(element("stock-today"), "Usage after retry", timeout: 30)
        XCTAssertFalse(retry.exists)
        XCTAssertGreaterThan(try gap() - missing, 20, "The timed-out page must not keep a blank usage row")
        goBack()

        openTab("Setup")
        scroll(to: element("more-menu"), "Menu")
        tap("more-menu")
        waitFor(element("coverage-summary"), "the menu", timeout: 40)
        scroll(to: element("menu-all-recipes"), "All recipes at the end of Menu", maxSwipes: 20)
        tap("menu-all-recipes")
        scroll(to: element("recipe-Fries"), "Fries in the list")
        try assertStill(["On the menu as"], "A recipe", until: "Version 1", holding: "GET .*/versions$") {
            self.tap("recipe-Fries", opening: "edit-recipe")
        }
        capture("work-29-recipe-opened")
    }

    /// Measure the first opening. A timeout or a failed request cannot pass as a stable layout.
    private func assertStill(_ parts: [String], _ page: String, until answer: String, holding request: String, _ open: () -> Void) throws {
        try Faults.set(.hold, request)
        addTeardownBlock { try Faults.clear() }
        open()
        var before: [String: CGRect] = [:]
        waitUntil("\(page) has arrived", timeout: 20) {
            let now = self.places(parts + [answer])
            defer { before = now }
            return now == before && parts.allSatisfy { now[$0] != nil }
        }
        XCTAssertNil(before[answer], "\(page): the answer is still on its way")
        try Faults.clear()
        var after: [String: CGRect] = [:]
        waitUntil("\(page) shows \(answer) on its first opening", timeout: 30) {
            after = self.places(parts + [answer])
            return after[answer] != nil || self.app.buttons["Retry"].exists
        }
        XCTAssertNotNil(after[answer], "\(page): first request failed")
        for part in parts {
            let (was, now) = (try XCTUnwrap(before[part], part), try XCTUnwrap(after[part], part))
            XCTAssertEqual(now.minY, was.minY, accuracy: 1, "\(page) moved \(part) after it had opened")
        }
    }

    /// Where the first element with each identifier or label is, all read at the same moment.
    private func places(_ names: [String]) -> [String: CGRect] {
        var found: [String: CGRect] = [:]
        func read(_ element: XCUIElementSnapshot) {
            for name in [element.identifier, element.label] where names.contains(name) && found[name] == nil { found[name] = element.frame }
            element.children.forEach(read)
        }
        if let screen = try? app.snapshot() { read(screen) }
        return found
    }

    // MARK: The manager's day

    func testADayWithItsTimesAndWhatAFingerHits() throws {
        let api = try OwnerAPI()
        let ticket = String(format: "39%02d", Int(Date().timeIntervalSince1970) % 100)
        _ = try api.posSendTicket(ticket: ticket, table: "12", items: [["catalogId": "itm_fries", "qty": "1", "hold": "NONE", "mods": []]])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        try api.cookFirstPortion(orderReference: ticket, station: "Fry", staff: Fixtures.fryer, steps: ["kitchen.startTask"])
        let target = try XCTUnwrap(api.get("/today")["targetTicketMinutes"] as? Int)
        try api.command("config.updateLocation", ["targetTicketMinutes": 1])
        addTeardownBlock { _ = try? api.command("config.updateLocation", ["targetTicketMinutes": target]) }

        // On a device in the restaurant's own zone, nothing is said about zones.
        launch(reset: true, timeZone: "America/New_York")
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)
        scroll(to: element("today-average"), "Average time")
        tap("today-average")
        reveal("time-\(ticket)", "the ticket in the list")
        XCTAssertFalse(element("zone-note").exists, "The device shows the restaurant's own time")
        goBack()

        // The pass on the owner's phone: the remake of one portion and its reasons.
        openTab("Kitchen")
        // The system reports only the icon. Test the actual hit area on all four sides.
        for (x, y) in [(0.0, -21.0), (-21.0, 0.0), (0.0, 21.0), (21.0, 0.0)] {
            waitFor(element("kitchen-now"), "Right now, on the kitchen")
            element("kitchen-now").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: x, dy: y)).tap()
            waitFor(element("tile-cooking"), "Right now, opened from its edge", timeout: 20)
            goBack()
        }
        tap("kitchen-now", opening: "tile-cooking")
        for tile in ["tile-decisions", "tile-ready", "tile-cooking", "tile-held"] { XCTAssertTrue(element(tile).exists, "\(tile) is counted") }
        capture("work-30-right-now")
        goBack()
        scroll(to: element("ticket-\(ticket)"), "the ticket at the pass", maxSwipes: 20)
        let part = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "remake-\(ticket)-")).firstMatch
        if !part.exists { showEachPortion(ticket) }
        expectTarget("remake-\(ticket)-1")
        capture("work-31-pass")

        // Yesterday, by name, in the same place as today.
        openTab("Today")
        scroll(to: element("day-previous"), "the day", direction: .down)
        let day = element("review-day").label
        expectTarget("day-previous")
        expectTarget("day-next")
        XCTAssertFalse(button("day-next").isEnabled, "There is no tomorrow yet")
        tap("day-previous")
        waitUntil("the day before", timeout: 30) { self.element("review-day").exists && self.element("review-day").label != day }
        XCTAssertTrue(button("day-next").isEnabled)
        capture("work-32-daily-review")
        // Two taps in a row go two days, also while the first is still on its way.
        let yesterday = element("review-day").label
        button("day-previous").tap()
        button("day-previous").tap()
        button("day-next").tap()
        button("day-next").tap()
        waitUntil("as many days back as forth", timeout: 30) { self.element("review-day").label == yesterday }
        tap("day-today")
        waitUntil("today again", timeout: 20) { self.element("review-day").label == day && !self.element("day-today").exists }

        openTab("Setup")
        tap("more-settings", opening: "location-timezone")
        tap("location-timezone", opening: "zone-Africa/Abidjan")
        expectTarget("zone-Africa/Abidjan", row: true)
        capture("work-33-time-zones")
        // At the very edge of the row, to prove that the row takes the tap and not only its words.
        app.cells.containing(NSPredicate(format: "identifier == %@", "zone-Africa/Abidjan")).firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.95)).tap()
        waitUntil("the edge of the row chose the zone", timeout: 10) { self.element("location-timezone").exists }
        goBack()

        scroll(to: element("more-team"), "Team", direction: .down)
        tap("more-team")
        tap("member-Marco Manager", opening: "sheet-confirm")
        scroll(to: element("password-code"), "Password code")
        tap("password-code", opening: "one-time-code")
        expectTarget("code-share")
        tap("code-done")
        waitUntil("the code closes", timeout: 20) { !self.element("one-time-code").exists }
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the person closes", timeout: 20) { !self.element("sheet-confirm").exists }
        goBack()

        tap("more-more", opening: "more-export")
        tap("more-export", opening: "export-day")
        tap("export-orders")
        expectTarget("export-share")
        capture("work-34-export")
        app.buttons["Done"].firstMatch.tap()
        waitUntil("the export closes", timeout: 20) { !self.element("export-share").exists }
        goBack()

        scroll(to: element("more-simpos"), "Simulated POS")
        tap("more-simpos", opening: "simpos-label")
        // Each event has buttons of its own: sending one again leaves the one beside it alone.
        func attempts() throws -> [String: Int] {
            Dictionary(try api.posEvents().compactMap { event in (event["id"] as? String).map { ($0, event["attempts"] as? Int ?? 0) } }) { first, _ in first }
        }
        let resend = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'sim-event-resend-'"))
        scroll(to: resend.element(boundBy: 1), "the buttons of the second event", maxSwipes: 14)
        let events = [0, 1].map { resend.element(boundBy: $0).identifier.replacingOccurrences(of: "sim-event-resend-", with: "") }
        XCTAssertNotEqual(events[0], events[1], "Two events can be told apart")
        for event in events { XCTAssertEqual(app.buttons.matching(identifier: "sim-event-resend-\(event)").count, 1, "One button sends \(event) again") }
        for step in ["deliver", "resend", "skip"] { expectTarget("sim-event-\(step)-\(events[1])") }
        capture("work-35-sim-events")
        let sent = try attempts()
        tap("sim-event-resend-\(events[1])")
        waitUntil("the second event is sent again", timeout: 30) { (try? attempts()[events[1]] ?? 0) == (sent[events[1]] ?? 0) + 1 }
        XCTAssertEqual(try attempts()[events[0]], sent[events[0]], "The first event was not sent again")
        goBack()

        // The reasons for taking stock off: all in sight, each big enough.
        openTab("Inventory")
        scroll(to: element("ingredient-Soda cans"), "the ingredient")
        tap("ingredient-Soda cans")
        tap("action-spoilage", opening: "quantity-field")
        let reasons = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'reason-choice-'"))
        waitUntil("the reasons show", timeout: 10) { reasons.count > 1 }
        let window = app.frame
        for index in 0 ..< reasons.count {
            let chip = reasons.element(boundBy: index)
            expectTarget(chip.identifier)
            XCTAssertTrue(chip.frame.minX >= 0 && chip.frame.maxX <= window.width, "\(chip.identifier) is within the screen's width")
        }
        capture("work-36-reasons")
        app.buttons["Cancel"].firstMatch.tap()

        // A ticket that a manager closed, at the largest text and on a device in another zone.
        var order = try XCTUnwrap(api.order(reference: ticket))
        waitUntil("the ticket is late enough to be closed", timeout: 90) {
            order = (try? api.order(reference: ticket)) ?? order
            return ((order["runs"] as? [[String: Any]])?.first?["canClose"] as? Bool) == true
        }
        let run = try XCTUnwrap((order["runs"] as? [[String: Any]])?.first)
        let header = try XCTUnwrap(order["order"] as? [String: Any])
        try api.command("kitchen.closeTicket", ["runId": run["id"] as? String ?? "", "outcome": "cooked",
                                                "expectedOrderVersion": header["version"] as? Int ?? 0, "expectedRunVersion": run["version"] as? Int ?? 0])
        app.terminate()
        launch(reset: false, extraArguments: largest, timeZone: "Europe/Paris")
        // What leads Today depends on the restaurant: the step of its setup that is left, or what needs attention.
        let leading = app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN %@ OR identifier BEGINSWITH 'fix-' OR identifier BEGINSWITH 'problem-'", ["overview-setup", "today-calm", "today-recovery", "today-late-now", "today-old-tickets", "today-decisions", "today-pos", "today-problems", "today-low"])).firstMatch
        waitFor(leading, "Today at the largest text size", timeout: 180)
        scroll(to: element("today-average"), "Average time", maxSwipes: 14)
        tap("today-average")
        let closed = reveal("time-\(ticket)", "the ticket that was closed", timeout: 90)
        XCTAssertTrue(closed.label.contains("Closed by a manager"), "saw “\(closed.label)”")
        XCTAssertEqual(closed.label.components(separatedBy: "No time").count, 2, "That it has no time is said once, saw “\(closed.label)”")
        capture("work-37-closed-largest-text")
        app.terminate()
        launch(reset: false, timeZone: "Europe/Paris")
        waitForFirstScreen("review-day", "Today on a device in another zone")
        scroll(to: element("today-average"), "Average time")
        tap("today-average")
        XCTAssertTrue(waitFor(element("zone-note"), "whose times these are", timeout: 40).label.contains("Eastern"))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "zone-note").count, 1, "Said once")
        capture("work-38-other-zone")
    }

    // MARK: After a restore

    /// The second restaurant is used, so that the first one's kitchen goes on meanwhile.
    func testACountAfterARestoreSaysWhatItDoes() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        let owner = "owner@cedar.example.test"
        let beans = "Espresso beans"
        try Conductor.beginRecovery(locationId: OwnerAPI(email: owner).locationId)
        // The restore ended the sessions from before it.
        let api = try OwnerAPI(email: owner)
        launch(reset: true, timeZone: "America/Chicago")
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn(email: owner)
        openTab("Setup")
        tap("more-more", opening: "more-recovery")
        tap("more-recovery", opening: "recovery-count-\(beans)")
        expectTarget("recovery-accept-\(beans)")
        expectTarget("recovery-count-\(beans)")
        capture("work-40-recovery")

        // Cancel after typing changes nothing.
        tap("recovery-count-\(beans)", opening: "recovery-amount")
        type("9", into: "recovery-amount")
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the sheet closes", timeout: 20) { !self.element("recovery-amount").exists }
        XCTAssertEqual(try api.stock(beans).onHand, "2.000000")

        tap("recovery-count-\(beans)", opening: "recovery-amount")
        XCTAssertFalse(button("sheet-confirm").isEnabled, "Nothing to record yet")
        XCTAssertTrue(element("recovery-ingredient").label.contains(beans), "The ingredient is named beside its amount")
        type("1.75", into: "recovery-amount")
        let effect = element("recovery-effect").label
        XCTAssertTrue(effect.contains("On hand becomes 1.750 kg") && effect.contains("2.000 kg"), "saw “\(effect)”")
        XCTAssertEqual(button("sheet-confirm").label, "Record count")
        capture("work-41-recovery-count")
        tap("sheet-confirm")
        waitUntil("the count is on the server", timeout: 30) { Decimal(string: (try? api.stock(beans).onHand) ?? "") == Decimal(string: "1.75") }
        waitUntil("nothing is left to confirm", timeout: 30) { !self.element("recovery-count-\(beans)").exists }
        let resume = app.buttons["Resume service"].firstMatch
        scroll(to: resume, "Resume service")
        waitUntil("the service can resume", timeout: 20) { resume.isEnabled }
        press(resume)
        waitUntil("the service goes on", timeout: 30) { ((try? api.get("/recovery"))?["case"] as? [String: Any])?["status"] as? String == "resumed" }
        capture("work-42-resumed")
    }
}

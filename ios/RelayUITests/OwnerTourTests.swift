import XCTest

/// The owner signs in to the ready synthetic restaurant and walks every area of the app. Along the
/// way they record a delivery, run a count with a delivery arriving before the count is finalized,
/// close a station and send its work on, put a dish without a station right, close a late ticket, and
/// add a second location and come back.
/// Runs on iPhone and on iPad; screenshots are kept for both size classes.
final class OwnerTourTests: RelayUITestCase {
    func testCountOnAnotherScreenNeedsConfirmationEvenForTheSameOwner() throws {
        try assertDevelopmentServer()
        let api = try OwnerAPI()
        let items = try XCTUnwrap(api.get("/inventory")["ingredients"] as? [[String: Any]])
        let soda = try XCTUnwrap(items.first { $0["name"] as? String == "Soda cans" }?["id"] as? String)
        let opened = try api.command("inventory.openCount", ["ingredientId": soda])
        let id = try XCTUnwrap((opened["result"] as? [String: Any])?["countId"] as? String)
        defer { _ = try? api.command("inventory.voidCount", ["countId": id, "reason": "Test finished"]) }
        launch(reset: true)
        waitForFirstScreen()
        signIn()
        openTab("Inventory")
        scroll(to: element("ingredient-Soda cans"), "Soda cans")
        tap("ingredient-Soda cans", opening: "count-record")
        tap("action-count")
        XCTAssertTrue(app.buttons["Start over"].waitForExistence(timeout: 5))
        if app.buttons["Cancel"].exists { app.buttons["Cancel"].tap() }
        let counts = try XCTUnwrap(api.get("/inventory/\(soda)")["counts"] as? [[String: Any]])
        XCTAssertEqual(counts.first { $0["id"] as? String == id }?["status"] as? String, "open")
    }

    func testStationSummaryOpensHandoffsAndReturnsToTheBoard() throws {
        launch(reset: true)
        waitForFirstScreen()
        signIn()
        openTab("Kitchen")
        tap("kitchen-now", opening: "tile-cooking")
        for id in ["tile-cooking", "tile-ready", "tile-held", "tile-decisions"] {
            expectTarget(id, row: true)
        }
        capture("station-summary")
        let handoffs = waitFor(element("tile-handed-off"), "Handed off", timeout: 8)
        let filter = element("orders-filter")
        let start = ProcessInfo.processInfo.systemUptime
        handoffs.tap()
        XCTAssertTrue(filter.waitForExistence(timeout: 8))
        let elapsed = ProcessInfo.processInfo.systemUptime - start
        print("Handed off to Orders in \(elapsed) seconds")
        XCTAssertLessThan(elapsed, 8, "Include the tap itself, even if the main thread stops responding")
        capture("handed-off-orders")
        // A menu picker can include its selection in its spoken label or in its value.
        XCTAssertTrue(filter.label.contains("Handed off") || filter.value as? String == "Handed off",
                      "Orders should open with Handed off selected")
        let api = try OwnerAPI()
        let day = try XCTUnwrap(api.get("/overview")["serviceDay"] as? String)
        let orders = try XCTUnwrap(api.get("/orders?serviceDay=\(day)&limit=100")["orders"] as? [[String: Any]])
        let handedOff = orders.filter { $0["kitchenState"] as? String == "handed_off" }
        let first = try XCTUnwrap(handedOff.first?["displayReference"] as? String)
        waitFor(element("order-\(first)"), "the first handoff")
        for order in orders where order["kitchenState"] as? String != "handed_off" {
            let reference = try XCTUnwrap(order["displayReference"] as? String)
            XCTAssertFalse(element("order-\(reference)").exists, "The handoff filter must exclude #\(reference)")
        }
        XCTAssertTrue(element("orders-every-day").exists, "The list is scoped to this service day")
        goBack()
        tap("tile-cooking")
        waitFor(element("kitchen-now"), "Back on the board", timeout: 8)
    }

    func testOrdersIncludesHeldTicketsInTheList() throws {
        try assertDevelopmentServer()
        let api = try OwnerAPI()
        let ticket = String(format: "6%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "12", items: [["catalogId": "itm_burger", "qty": "1", "hold": "HOLD", "mods": []]])
        waitUntil("the held order arrives", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        launch(reset: true)
        waitForFirstScreen()
        signIn()
        let orders = waitFor(element("today-completed"), "Today")
        let overview = try XCTUnwrap(api.get("/overview")["kitchen"] as? [String: Any])
        let expected = try XCTUnwrap(overview["ordersToday"] as? Int)
        XCTAssertEqual(orders.value as? String, String(expected))
        tap("today-completed", opening: "order-\(ticket)")
    }

    func testOwnerWalksEveryAreaAndRecordsStock() throws {
        let api = try OwnerAPI()
        // A ticket from the Simulated POS so Orders has something this run created.
        let ticket = String(format: "7%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "4", items: [
            ["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": [["id": "mod_cheese"]]],
            ["catalogId": "itm_fries", "qty": "2", "hold": "NONE", "mods": []],
        ])
        waitUntil("the ticket reaches the kitchen through the intake path", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        // A dish without a station, ordered: the problem the owner puts right on its problem.
        let special = try menuItem("Chef special", api)
        try api.command("config.mapMenuItem", ["menuItemId": special.id, "stationIds": [String]()])
        let stuck = String(format: "8%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: stuck, table: "5", items: [["catalogId": "itm_special", "qty": "1", "hold": "NONE", "mods": [[String: String]]()]])
        waitUntil("the order without a station arrives", timeout: 40) { (try? api.order(reference: stuck)) != nil }
        // A station that is about to close, with a dish of its own.
        let closing = "Counter \(ticket)"
        let made = try api.command("config.createStation", ["label": closing])
        let closingId = try XCTUnwrap((made["result"] as? [String: Any])?["stationId"] as? String, "the new station's id")
        try api.command("config.mapMenuItem", ["menuItemId": menuItem("Soda", api).id, "stationIds": [closingId]])

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        // Where a code for a forgotten password is used.
        scroll(to: element("go-forgot-password"), "Forgot password?")
        tap("go-forgot-password", opening: "go-password-code")
        tap("go-password-code", opening: "reset-code")
        capture("00-password-code")
        goBack()
        goBack()
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)
        try assertDevelopmentServer()
        // A dish has no station: Today is not calm, and says it with the button that puts it right.
        let problems = try XCTUnwrap((api.get("/today")["attention"] as? [String: Any])?["openExceptions"] as? Int, "the open problems from the server")
        XCTAssertGreaterThan(problems, 0, "The dish without a station is a problem to review")
        XCTAssertFalse(element("today-calm").exists, "Today is calm although a dish has no station")
        let problem = waitFor(element("fix-UNROUTED_ITEM"), "the dish without a station, on Today")
        XCTAssertTrue(problem.label.contains("Chef special") && problem.label.contains("Choose its station"), "It names the dish and the step, saw “\(problem.label)”")
        capture("01-today")

        // Today: each number is the one the server holds, and each opens the list behind it.
        let today = try api.get("/today")
        let numbers = try XCTUnwrap(today["numbers"] as? [String: Any], "Today's numbers from the server")
        // The number can move while tickets are open, so it is compared with a fresh read.
        func agrees(_ id: String, _ what: String, _ expected: @escaping ([String: Any]) -> String?) {
            scroll(to: element(id), what)
            waitUntil("Today shows \(what) as the server has it", timeout: 30) {
                guard let now = try? api.get("/today"), let text = expected(now) else { return false }
                return self.element(id).value as? String == text
            }
        }
        func number(_ key: String, _ day: [String: Any]) -> Int? { (day["numbers"] as? [String: Any])?[key] as? Int }
        agrees("today-completed", "orders") { day in
            guard let date = day["serviceDay"] as? String,
                  let list = try? api.get("/orders?serviceDay=\(date)&limit=100"),
                  let orders = list["orders"] as? [[String: Any]] else { return nil }
            return String(orders.count)
        }
        waitUntil("and how many of them were handed off", timeout: 20) {
            guard let now = try? api.get("/today"), let count = number("ordersCompleted", now) else { return false }
            return self.element("today-completed").label.contains("\(count) handed off")
        }
        agrees("today-late", "late-orders") { number("lateOrders", $0).map(String.init) }
        agrees("today-remakes", "remakes and waste") { day in
            guard let remakes = number("remakes", day), let wasted = number("wasted", day) else { return nil }
            return "\(remakes) remade · \(wasted) wasted"
        }
        // Stock is said in one row: the ingredient by name, or how many there are.
        scroll(to: element("day-previous"), "the top of Today", direction: .down)
        waitUntil("Today says what runs low as the server has it", timeout: 30) {
            guard let now = try? api.get("/today"), let low = now["low"] as? [[String: Any]] else { return false }
            guard self.element("today-low").exists else { return low.allSatisfy { $0["status"] as? String == "negative" } }
            let words = self.element("today-low").label
            return low.contains { words.contains($0["name"] as? String ?? "?") } || words.contains("\(low.count) ingredient")
                || words.contains("\(low.filter { $0["status"] as? String != "negative" }.count) ingredient")
        }
        for (id, name) in [("today-late", "late-orders"), ("today-remakes", "remakes-and-waste"), ("today-report", "full-report")] {
            scroll(to: element(id), name)
            tap(id)
            waitUntil("the \(name) list finishes loading", timeout: 40) {
                !self.app.activityIndicators.firstMatch.exists && !self.app.staticTexts["Couldn’t load"].exists
            }
            Thread.sleep(forTimeInterval: 0.6)
            capture("01-today-\(name)")
            goBack()
        }
        scroll(to: element("today-average"), "Average time", direction: .down)
        tap("today-average")
        reveal("time-\(ticket)", "the new ticket in the list behind Average time")
        capture("01-today-time-per-order")
        goBack()
        checkpoints.append("Today, as the server has it: \(numbers.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", "))")

        // Orders: search, open, timeline.
        scroll(to: element("today-completed"), "Orders on Today", direction: .down)
        tap("today-completed")
        waitFor(element("order-\(ticket)"), "the order in the list of today", timeout: 40)
        // From one day to all of them: an older ticket is found here too.
        tap("orders-every-day")
        waitUntil("the list is of every day", timeout: 20) { !self.element("orders-every-day").exists && self.element("order-\(ticket)").exists }
        tap("order-\(ticket)", timeout: 40)
        waitFor(app.navigationBars["#\(ticket)"], "the order detail", timeout: 30)
        capture("02-order-detail")
        goBack()
        goBack()

        // Kitchen: the same live board the pass sees.
        openTab("Kitchen")
        reveal("ticket-\(ticket)", "the ticket on the live board")
        // Its name stands in the bar beside the buttons, where the solid bar cannot cover it.
        let kitchenTitle = waitFor(app.navigationBars["Kitchen"].staticTexts["Kitchen"], "the kitchen's title")
        XCTAssertEqual(kitchenTitle.frame.midY, element("kitchen-now").frame.midY, accuracy: 8, "The title is in the bar")
        capture("03-kitchen-board")

        // Inventory: on hand, reserved and available are separate figures.
        openTab("Inventory")
        waitFor(element("ingredient-Ground beef"), "the inventory list", timeout: 40)
        capture("04-inventory")

        // A delivery of buns.
        let bunsBefore = try api.stock("Burger buns")
        tap("ingredient-Burger buns")
        tap("action-receive", timeout: 30)
        type("12", into: "quantity-field")
        tap("sheet-confirm")
        let expectedBuns = (Decimal(string: bunsBefore.onHand) ?? 0) + 12
        waitUntil("the delivery is on the server", timeout: 30) { Decimal(string: (try? api.stock("Burger buns").onHand) ?? "") == expectedBuns }
        waitUntil("the screen shows the new on-hand figure", timeout: 30) { self.element("stock-on-hand").label.contains("\(expectedBuns)") }
        capture("05-ingredient-after-delivery")
        goBack()

        // Two pounds of beef, for an ingredient kept in kilograms: the server converts, exactly.
        let beefBefore = try XCTUnwrap(Decimal(string: api.stock("Ground beef").onHand))
        scroll(to: element("ingredient-Ground beef"), "Ground beef in the list", direction: .down)
        tap("ingredient-Ground beef")
        tap("action-receive", timeout: 30)
        type("2", into: "quantity-field")
        // The units are beside the amount, one tap each, with the keyboard still open.
        tap("unit-lb")
        waitUntil("lb is chosen", timeout: 5) { self.element("unit-lb").isSelected }
        capture("05-units")
        tap("sheet-confirm")
        let beefAfter = beefBefore + (try XCTUnwrap(Decimal(string: "0.907185")))
        waitUntil("two pounds arrive as 0.907185 kg", timeout: 30) { Decimal(string: (try? api.stock("Ground beef").onHand) ?? "") == beefAfter }
        checkpoints.append("2 lb received for an ingredient kept in kg: \(beefBefore) + 0.907185 = \(beefAfter)")
        goBack()

        // A count of soda cans: 45 counted, and 24 arrive before Save. The app asks which came first.
        // Counted before the delivery, so both are there: 45 + 24 = 69.
        app.swipeDown()
        scroll(to: element("ingredient-Soda cans"), "Soda cans in the list")
        tap("ingredient-Soda cans")
        tap("action-count", opening: "quantity-field")
        let soda = try XCTUnwrap((api.get("/inventory")["ingredients"] as? [[String: Any]])?.first { $0["name"] as? String == "Soda cans" }?["id"] as? String)
        try api.command("inventory.receive", ["ingredientId": soda, "quantity": "24", "unit": "each"])
        type("45", into: "quantity-field")
        tap("sheet-confirm")
        let question = waitFor(app.alerts.firstMatch, "the question about the delivery", timeout: 30)
        XCTAssertTrue(question.staticTexts["24 each came in while you counted."].exists, "saw “\(question.label)”")
        capture("06-count-question")
        question.buttons["Before"].tap()
        waitUntil("the count is finished with the delivery kept", timeout: 30) { Decimal(string: (try? api.stock("Soda cans").onHand) ?? "") == 69 }
        checkpoints.append("Count with a delivery before Save: soda cans \(try api.stock("Soda cans"))")
        waitUntil("the screen shows 69 on hand", timeout: 30) { self.element("stock-on-hand").label.contains("69") }
        XCTAssertFalse(element("count-record").exists, "No count is left open")
        capture("06-count-finished")

        // Nothing moves this time, so nothing is asked: 68 cans are on the shelf.
        tap("action-count", opening: "quantity-field")
        type("68", into: "quantity-field")
        tap("sheet-confirm")
        waitUntil("the count is on the server", timeout: 30) { Decimal(string: (try? api.stock("Soda cans").onHand) ?? "") == 68 }
        checkpoints.append("Count with nothing moving: soda cans \(try api.stock("Soda cans"))")
        waitUntil("the screen shows 68 on hand", timeout: 30) { self.element("stock-on-hand").label.contains("68") }
        capture("06b-count-without-question")
        goBack()

        // Everything under Setup opens and loads from the server.
        openTab("Setup")
        for row in ["more-menu", "more-team", "more-settings", "my-account", "more-more"] { XCTAssertTrue(element(row).exists, "\(row) is one of the five rows") }
        capture("07-setup-five-rows")
        // First what is one tap away, then what waits under More. `under` is the row that leads there.
        let areas: [(id: String, name: String, under: String?)] = [
            ("more-menu", "menu", nil), ("more-team", "team-and-devices", nil), ("more-integration", "integration", "more-settings"), ("more-settings", "restaurant", nil),
            ("my-account", "my-account", nil), ("more-setup", "setup", "more-more"), ("more-exceptions", "problems", "more-more"),
            ("more-audit", "audit", "more-more"), ("more-support", "support-access", "more-more"), ("more-simpos", "simulated-pos", "more-more"),
        ]
        var number = 7
        for area in areas {
            if let under = area.under { tap(under, opening: area.id) }
            scroll(to: element(area.id), area.name)
            tap(area.id)
            waitUntil("\(area.name) finishes loading", timeout: 40) {
                !self.app.activityIndicators.firstMatch.exists && !self.app.staticTexts["Couldn’t load"].exists
            }
            if area.id == "more-integration" {
                waitFor(element("integration-status"), "the integration status", timeout: 30)
            }
            if area.id == "more-simpos" {
                XCTAssertTrue(waitFor(element("simpos-label"), "the Simulated POS label", timeout: 30).label.contains("Simulated POS"))
            }
            Thread.sleep(forTimeInterval: 0.8)
            capture(String(format: "%02d-%@", number, area.name))
            number += 1
            switch area.id {
            case "more-menu":
                openAllRecipes()
                scroll(to: element("menu-stations"), "Stations at the end of Menu")
                tap("menu-stations", opening: "add-station")
                capture("menu-stations")
                try closeStation(closing, api)
                goBack()
            case "more-team": makePasswordCode()
            case "more-exceptions": try routeWaitingDish(stuck, api)
            default: break
            }
            goBack()
            if area.under != nil { goBack() }
        }

        // Export through the system share sheet.
        tap("more-more", opening: "more-export")
        tap("more-export")
        waitFor(element("export-day"), "the day of the export")
        tap("export-orders", timeout: 30)
        waitFor(element("export-share"), "the share button for the export", timeout: 40)
        capture("\(number)-export-ready")
        // The sheet first: Setup is still on the export screen until that is left as well.
        app.buttons["Done"].firstMatch.tap()
        waitUntil("the export sheet closes", timeout: 20) { !self.element("export-share").exists }
        goBack()
        waitFor(element("more-export"), "More again after the export", timeout: 20)
        goBack()

        try closeLateTicket(ticket, api)
        try addLocationAndComeBack("Annex \(ticket)", api)
    }

    private func menuItem(_ name: String, _ api: OwnerAPI) throws -> (id: String, stationIds: [String]) {
        let item = try XCTUnwrap((api.get("/menu")["items"] as? [[String: Any]])?.first { $0["name"] as? String == name }, "\(name) is on the menu")
        return (try XCTUnwrap(item["id"] as? String), item["stationIds"] as? [String] ?? [])
    }

    /// The recipes, also those for dishes that are not on the menu, are at the end of Menu.
    private func openAllRecipes() {
        scroll(to: element("menu-all-recipes"), "All recipes at the end of Menu", maxSwipes: 20)
        tap("menu-all-recipes")
        waitFor(element("recipe-Fries"), "the recipes", timeout: 40)
        capture("06c-recipes")
        goBack()
    }

    /// A station that dishes still go to is not removed: the app offers to move its work, then removes it.
    private func closeStation(_ label: String, _ api: OwnerAPI) throws {
        scroll(to: element("station-options-\(label)"), "the station to close")
        expectTarget("station-options-\(label)")
        tap("station-options-\(label)")
        let remove = waitFor(app.buttons["Remove"].firstMatch, "Remove in the station's menu", timeout: 15)
        remove.tap()
        confirmDialog("Remove \(label)")
        tap("move-to-Assembly")
        capture("station-move-work")
        tap("sheet-confirm")
        waitUntil("the station is gone and its dish is made at Assembly", timeout: 30) {
            guard let stations = try? api.stations(), let soda = try? self.menuItem("Soda", api) else { return false }
            return stations[label] == nil && soda.stationIds == [stations["Assembly"] ?? ""]
        }
        waitUntil("the sheet closes", timeout: 20) { !self.element("sheet-confirm").exists }
    }

    private func makePasswordCode() {
        tap("member-Marco Manager", opening: "sheet-confirm")
        scroll(to: element("password-code"), "Password code for the manager")
        tap("password-code", opening: "one-time-code")
        capture("team-password-code")
        tap("code-done")
        waitUntil("the code closes", timeout: 20) { !self.element("one-time-code").exists }
        app.buttons["Cancel"].firstMatch.tap()
        waitUntil("the person closes", timeout: 20) { !self.element("sheet-confirm").exists }
    }

    /// Choosing the station on the problem itself also sends the order that was waiting for it.
    private func routeWaitingDish(_ ticket: String, _ api: OwnerAPI) throws {
        let grill = try XCTUnwrap(api.stations()["Grill"])
        reveal("fix-UNROUTED_ITEM", "the button that fixes the dish without a station")
        tap("fix-UNROUTED_ITEM", opening: "station-toggle-Grill")
        toggleOn("station-toggle-Grill")
        capture("exception-choose-station")
        tap("sheet-confirm")
        waitUntil("the dish has its station and the order went to the kitchen", timeout: 30) {
            guard (try? self.menuItem("Chef special", api).stationIds) == [grill], let order = try? api.order(reference: ticket) else { return false }
            let lines = (order["lines"] as? [[String: Any]]) ?? []
            return !lines.isEmpty && lines.allSatisfy { $0["blockedReason"] is NSNull || $0["blockedReason"] == nil }
        }
        waitUntil("the sheet closes", timeout: 20) { !self.element("sheet-confirm").exists }
    }

    /// The row on Today leads to the late ticket, and closing it is recorded on the order.
    private func closeLateTicket(_ ticket: String, _ api: OwnerAPI) throws {
        let target = try XCTUnwrap(api.get("/today")["targetTicketMinutes"] as? Int)
        // The ticket is a few minutes old by now, which is late for a kitchen that promises one.
        try api.command("config.updateLocation", ["targetTicketMinutes": 1])
        defer { _ = try? api.command("config.updateLocation", ["targetTicketMinutes": target]) }
        openTab("Today")
        scroll(to: element("day-previous"), "the top of Today", direction: .down)
        waitUntil("Today says that an order is late", timeout: 40) { self.element("today-late-now").exists && self.element("today-late-now").label.contains("late right now") }
        capture("today-late-now")
        try checkLateCountWithoutInteraction(api)
        scroll(to: element("today-late-now"), "the late orders", direction: .down)
        tap("today-late-now")
        reveal("time-\(ticket)", "the late ticket")
        tap("time-\(ticket)")
        scroll(to: element("close-ticket"), "Close ticket on the order")
        tap("close-ticket", opening: "close-cooked")
        tap("close-cooked")
        capture("order-close-ticket")
        tap("sheet-confirm")
        reveal("run-closed-1", "who closed the ticket and how")
        XCTAssertTrue(element("run-closed-1").label.contains("it was cooked"))
        let runs = try XCTUnwrap(api.order(reference: ticket)?["runs"] as? [[String: Any]])
        XCTAssertEqual(runs.first?["closedOutcome"] as? String, "cooked")
        capture("order-closed")
        goBack()
        goBack()
    }

    /// Leave Today open across the one-minute target. No pull to refresh, navigation or
    /// kitchen action should be needed to move the count.
    private func checkLateCountWithoutInteraction(_ api: OwnerAPI) throws {
        let reference = String(format: "6%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: reference, table: "6", items: [
            ["catalogId": "itm_fries", "qty": "1", "hold": "NONE", "mods": []],
        ])
        func count(whenLate late: Bool) -> Int? {
            guard let today = try? api.get("/today"),
                  let tickets = today["tickets"] as? [[String: Any]],
                  let row = tickets.first(where: { $0["displayReference"] as? String == reference }),
                  row["late"] as? Bool == late else { return nil }
            return (today["numbers"] as? [String: Any])?["lateOrders"] as? Int
        }
        var before: Int?
        waitUntil("the new ticket is on time and Today agrees", timeout: 40) {
            guard let count = count(whenLate: false), self.element("today-late").value as? String == "\(count)" else { return false }
            before = count
            return true
        }
        let initial = try XCTUnwrap(before)
        waitUntil("the server counts the new ticket as late", timeout: 90) { count(whenLate: true) != nil }
        let after = try XCTUnwrap(count(whenLate: true))
        XCTAssertGreaterThan(after, initial)
        waitUntil("Today updates without a kitchen event", timeout: 30) {
            self.element("today-late").value as? String == "\(after)"
        }
        checkpoints.append("Late orders without interaction: \(initial) to \(after)")
    }

    /// A second location starts empty and opens at once; the first one is as it was on coming back.
    private func addLocationAndComeBack(_ name: String, _ api: OwnerAPI) throws {
        let session = try XCTUnwrap(HTTP.send("GET", "\(api.base)/session", token: api.token) as? [String: Any])
        let locations = ((session["businesses"] as? [[String: Any]]) ?? []).flatMap { ($0["locations"] as? [[String: Any]]) ?? [] }
        let first = try XCTUnwrap(locations.first { $0["id"] as? String == api.locationId }?["name"] as? String)
        openTab("Setup")
        tap("more-settings", opening: "add-location")
        tap("add-location", opening: "new-location-name")
        type(name, into: "new-location-name")
        capture("location-add")
        tap("create-location")
        waitFor(element("overview-setup"), "the new location, waiting to be set up", timeout: 60)
        waitUntil("the keyboard goes away with the page it was for", timeout: 5) { !self.app.keyboards.firstMatch.exists }
        capture("location-new")
        openTab("Inventory")
        waitUntil("the new location's stock loads", timeout: 30) { !self.app.activityIndicators.firstMatch.exists }
        XCTAssertFalse(element("ingredient-Ground beef").exists, "The first location's stock must not show in the second")
        openTab("Setup")
        tap("switch-location", opening: "location-\(first)")
        capture("location-switch")
        tap("location-\(first)")
        waitFor(element("review-day"), "Today at the first location", timeout: 60)
        openTab("Inventory")
        waitFor(element("ingredient-Ground beef"), "the first location's own stock", timeout: 40)
    }
}

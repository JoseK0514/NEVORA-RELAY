import XCTest

/// The owner signs in to the ready synthetic restaurant and walks every area of the app. Along the
/// way they record a delivery, run a count with a delivery arriving before the count is finalized,
/// close a station and send its work on, put a dish without a station right, close a late ticket, and
/// add a second location and come back.
/// Runs on iPhone and on iPad; screenshots are kept for both size classes.
final class OwnerTourTests: RelayUITestCase {
    func testOwnerWalksEveryAreaAndRecordsStock() throws {
        let api = try OwnerAPI()
        // A ticket from the Simulated POS so Orders has something this run created.
        let ticket = String(format: "7%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "4", items: [
            ["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": [["id": "mod_cheese"]]],
            ["catalogId": "itm_fries", "qty": "2", "hold": "NONE", "mods": []],
        ])
        waitUntil("the ticket reaches the kitchen through the intake path", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        // A dish without a station, ordered: the problem the owner puts right under Exceptions.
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
        waitFor(element("today-completed"), "Today", timeout: 60)
        XCTAssertTrue(waitFor(element("environment-badge"), "the environment badge").label.contains("Development"))
        // The sentence at the top: a dish has no station, so it is not the calm one. Both have the same
        // identifier, so the words are read. The problem is the sentence itself, or a row under a more
        // urgent one.
        let problems = try XCTUnwrap((api.get("/today")["attention"] as? [String: Any])?["openExceptions"] as? Int, "the open problems from the server")
        XCTAssertGreaterThan(problems, 0, "The dish without a station is a problem to review")
        let sentence = waitFor(element("today-attention"), "the sentence at the top of Today")
        XCTAssertFalse(sentence.label.contains("Nothing needs your attention"), "Today is calm although a dish has no station")
        XCTAssertTrue(sentence.label.contains("to review") || element("today-problems").label.contains("to review"), "Today says that there is a problem to review, saw “\(sentence.label)”")
        capture("01-today")

        // Today: each number is the one the server holds, and each opens the list behind it.
        let today = try api.get("/today")
        let numbers = try XCTUnwrap(today["numbers"] as? [String: Any], "Today's numbers from the server")
        let rows: [(id: String, key: String, name: String)] = [
            ("today-completed", "ordersCompleted", "orders-completed"), ("today-late", "lateOrders", "late-orders"),
            ("today-remakes", "remakes", "remakes"), ("today-low", "runningLow", "running-low"), ("today-wasted", "wasted", "wasted"),
        ]
        for row in rows {
            _ = try XCTUnwrap(numbers[row.key] as? Int, "\(row.key) from the server")
            scroll(to: element(row.id), row.name)
            // The number can move while tickets are open, so it is compared with a fresh read.
            waitUntil("Today shows \(row.name) as the server has it", timeout: 30) {
                guard let now = ((try? api.get("/today"))?["numbers"] as? [String: Any])?[row.key] as? Int else { return false }
                return self.element(row.id).value as? String == "\(now)"
            }
            tap(row.id)
            waitUntil("the \(row.name) list finishes loading", timeout: 40) {
                !self.app.activityIndicators.firstMatch.exists && !self.app.staticTexts["Couldn’t load"].exists
            }
            Thread.sleep(forTimeInterval: 0.6)
            capture("01-today-\(row.name)")
            goBack()
        }
        tap("today-average")
        reveal("time-\(ticket)", "the new ticket in the list behind Average time")
        capture("01-today-time-per-order")
        goBack()
        checkpoints.append("Today, as the server has it: \(numbers.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", "))")

        // Orders: search, open, timeline.
        scroll(to: element("tile-orders-today"), "Orders on Today")
        tap("tile-orders-today")
        tap("order-\(ticket)", timeout: 40)
        waitFor(app.navigationBars["#\(ticket)"], "the order detail", timeout: 30)
        capture("02-order-detail")
        goBack()
        goBack()

        // Kitchen: the same live board the pass sees.
        openTab("Kitchen")
        reveal("ticket-\(ticket)", "the ticket on the live board")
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

        // A count of soda cans: 45 counted, then 24 delivered before the count is finalized.
        // Finalizing keeps the delivery: 45 + 24 = 69.
        scroll(to: element("ingredient-Soda cans"), "Soda cans in the list")
        tap("ingredient-Soda cans")
        // The count that keeps later deliveries is under Details. Starting it opens the
        // counted-amount sheet directly.
        scroll(to: element("ingredient-details"), "Details on the ingredient")
        tap("ingredient-details")
        scroll(to: element("action-count-long"), "Count while stock is moving")
        tap("action-count-long", timeout: 30)
        type("45", into: "quantity-field")
        tap("sheet-confirm")
        waitFor(element("count-finalize"), "Finalize count", timeout: 30)
        goBack()
        scroll(to: element("action-receive"), "Add stock", direction: .down)
        tap("action-receive")
        type("24", into: "quantity-field")
        tap("sheet-confirm")
        Thread.sleep(forTimeInterval: 1.5)
        scroll(to: element("count-finalize"), "Finalize count")
        tap("count-finalize")
        waitUntil("the count is finalized with the later delivery kept", timeout: 30) { Decimal(string: (try? api.stock("Soda cans").onHand) ?? "") == 69 }
        checkpoints.append("Count with a delivery before finalizing: soda cans \(try api.stock("Soda cans"))")
        scroll(to: element("stock-on-hand"), "the stock figures", direction: .down)
        waitUntil("the screen shows 69 on hand", timeout: 30) { self.element("stock-on-hand").label.contains("69") }
        capture("06-count-finalized")

        // A count in one step: 68 cans are on the shelf, so the books become 68.
        tap("action-count", timeout: 30)
        type("68", into: "quantity-field")
        tap("sheet-confirm")
        waitUntil("the one-step count is on the server", timeout: 30) { Decimal(string: (try? api.stock("Soda cans").onHand) ?? "") == 68 }
        checkpoints.append("Count in one step: soda cans \(try api.stock("Soda cans"))")
        waitUntil("the screen shows 68 on hand", timeout: 30) { self.element("stock-on-hand").label.contains("68") }
        capture("06b-count-one-step")
        goBack()

        // Recipes live with the stock they use.
        scroll(to: element("inventory-recipes"), "Recipes in Inventory", direction: .down)
        tap("inventory-recipes")
        waitUntil("recipes finish loading", timeout: 40) {
            !self.app.activityIndicators.firstMatch.exists && !self.app.staticTexts["Couldn’t load"].exists
        }
        Thread.sleep(forTimeInterval: 0.8)
        capture("06c-recipes")
        goBack()

        // Everything under Setup opens and loads from the server.
        openTab("Setup")
        let areas: [(id: String, name: String)] = [
            // In the order they are on screen, so the list only ever has to scroll one way.
            ("more-setup", "setup"), ("more-menu", "menu-routing"), ("more-categories", "category-routing"), ("more-stations", "stations"),
            ("more-team", "team"), ("more-devices", "devices"), ("more-integration", "integration"), ("more-settings", "settings"),
            ("more-daily", "daily-review"), ("more-exceptions", "exceptions"), ("more-audit", "audit"), ("more-simpos", "simulated-pos"),
        ]
        var number = 7
        for area in areas {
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
            case "more-stations": try closeStation(closing, api)
            case "more-team": makePasswordCode()
            case "more-exceptions": try routeWaitingDish(stuck, api)
            default: break
            }
            goBack()
        }

        // Export through the system share sheet.
        scroll(to: element("more-export"), "export")
        tap("more-export")
        waitFor(element("export-day"), "the day of the export")
        tap("export-orders", timeout: 30)
        waitFor(element("export-share"), "the share button for the export", timeout: 40)
        capture("\(number)-export-ready")
        // The sheet first: Setup is still on the export screen until that is left as well.
        app.buttons["Done"].firstMatch.tap()
        waitUntil("the export sheet closes", timeout: 20) { !self.element("export-share").exists }
        goBack()
        waitFor(element("more-export"), "Setup again after the export", timeout: 20)

        try closeLateTicket(ticket, api)
        try addLocationAndComeBack("Annex \(ticket)", api)
    }

    private func menuItem(_ name: String, _ api: OwnerAPI) throws -> (id: String, stationIds: [String]) {
        let item = try XCTUnwrap((api.get("/menu")["items"] as? [[String: Any]])?.first { $0["name"] as? String == name }, "\(name) is on the menu")
        return (try XCTUnwrap(item["id"] as? String), item["stationIds"] as? [String] ?? [])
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

    /// The sentence on Today leads to the late ticket, and closing it is recorded on the order.
    private func closeLateTicket(_ ticket: String, _ api: OwnerAPI) throws {
        let target = try XCTUnwrap(api.get("/today")["targetTicketMinutes"] as? Int)
        // The ticket is a few minutes old by now, which is late for a kitchen that promises one.
        try api.command("config.updateLocation", ["targetTicketMinutes": 1])
        defer { _ = try? api.command("config.updateLocation", ["targetTicketMinutes": target]) }
        openTab("Today")
        scroll(to: element("today-attention"), "the sentence at the top of Today", direction: .down)
        waitUntil("Today says that an order is late", timeout: 40) { self.element("today-attention").label.contains("late right now") }
        capture("today-late-now")
        try checkLateCountWithoutInteraction(api)
        tap("today-attention")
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
        scroll(to: element("add-location"), "Add location", direction: .down)
        tap("add-location", opening: "new-location-name")
        type(name, into: "new-location-name")
        capture("location-add")
        tap("create-location")
        waitFor(element("overview-setup"), "the new location, waiting to be set up", timeout: 60)
        capture("location-new")
        openTab("Inventory")
        waitUntil("the new location's stock loads", timeout: 30) { !self.app.activityIndicators.firstMatch.exists }
        XCTAssertFalse(element("ingredient-Ground beef").exists, "The first location's stock must not show in the second")
        openTab("Setup")
        tap("switch-location", opening: "location-\(first)")
        capture("location-switch")
        tap("location-\(first)")
        waitFor(element("today-completed"), "Today at the first location", timeout: 60)
        openTab("Inventory")
        waitFor(element("ingredient-Ground beef"), "the first location's own stock", timeout: 40)
    }
}

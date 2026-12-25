import XCTest

/// The owner signs in to the ready synthetic restaurant and walks every area of the app. Along the
/// way they record a delivery and run a count with a delivery arriving before the count is finalized.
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

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn()
        waitFor(element("today-completed"), "Today", timeout: 60)
        XCTAssertTrue(waitFor(element("environment-badge"), "the environment badge").label.contains("Development"))
        capture("01-today")

        // Today: each number is the one the server holds, and each opens the list behind it.
        let today = try api.get("/today")
        let numbers = try XCTUnwrap(today["numbers"] as? [String: Any], "Today's numbers from the server")
        let rows: [(id: String, key: String, name: String)] = [
            ("today-completed", "ordersCompleted", "orders-completed"), ("today-late", "lateOrders", "late-orders"),
            ("today-remakes", "remakes", "remakes"), ("today-low", "runningLow", "running-low"), ("today-wasted", "wasted", "wasted"),
        ]
        for row in rows {
            let expected = try XCTUnwrap(numbers[row.key] as? Int, "\(row.key) from the server")
            scroll(to: element(row.id), row.name)
            // The number can move while tickets are open, so it is compared with a fresh read.
            waitUntil("Today shows \(row.name) as the server has it", timeout: 30) {
                let now = ((try? api.get("/today"))?["numbers"] as? [String: Any])?[row.key] as? Int ?? expected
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
            goBack()
        }

        // Export through the system share sheet.
        scroll(to: element("more-export"), "export")
        tap("more-export")
        tap("export-orders", timeout: 30)
        waitFor(element("export-share"), "the share button for the export", timeout: 40)
        capture("\(number)-export-ready")
    }
}

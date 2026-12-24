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
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 60)
        signIn()
        waitFor(element("tile-orders-today"), "the overview", timeout: 60)
        XCTAssertTrue(waitFor(element("environment-badge"), "the environment badge").label.contains("Development"))
        capture("01-overview")

        // Orders: search, open, timeline.
        openTab("Orders")
        tap("order-\(ticket)", timeout: 40)
        waitFor(app.navigationBars["#\(ticket)"], "the order detail", timeout: 30)
        capture("02-order-detail")
        goBack()

        // Kitchen: the same live board the pass sees.
        openTab("Kitchen")
        waitFor(element("ticket-\(ticket)"), "the ticket on the live board", timeout: 40)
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

        // A count of soda cans: 45 counted, then 24 delivered before the count is finalized.
        // Finalizing keeps the delivery: 45 + 24 = 69.
        scroll(to: element("ingredient-Soda cans"), "Soda cans in the list")
        tap("ingredient-Soda cans")
        tap("action-count", timeout: 30)
        tap("count-record", timeout: 30)
        type("45", into: "quantity-field")
        tap("sheet-confirm")
        waitFor(element("count-finalize"), "Finalize count", timeout: 30)
        scroll(to: element("action-receive"), "Receive stock", direction: .down)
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
        goBack()

        // Everything under More opens and loads from the server.
        openTab("More")
        let areas: [(id: String, name: String)] = [
            ("more-setup", "setup"), ("more-recipes", "recipes"), ("more-menu", "menu-routing"), ("more-stations", "stations"),
            ("more-team", "team"), ("more-devices", "devices"), ("more-daily", "daily-review"), ("more-exceptions", "exceptions"),
            ("more-audit", "audit"), ("more-integration", "integration"), ("more-settings", "settings"), ("more-simpos", "simulated-pos"),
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

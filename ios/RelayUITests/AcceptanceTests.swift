import XCTest

// Acceptance A, driven through the app on two simulators at the same time.
//
//   iPhone: a line tablet paired for Grill and Assembly. Gary (Grill) and Ana (Assembly) take
//           turns unlocking it with their own PINs, and each sees only their station's work.
//   iPad:   the pass tablet. Eli (expediter) watches the order, hands it off, opens one
//           replacement run and hands that off too.
//
// The POS is played through the Simulated POS controls; tickets reach the kitchen over the real
// intake path. Stock is read back from the server at every checkpoint and must match exactly.

private let burger = "Burger"

final class AcceptanceLineDeviceTests: RelayUITestCase {
    func testAcceptanceA_LineDevice() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs both simulators: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let ticket = Fixtures.ticket

        // A clean synthetic restaurant: 5.000 kg beef and 10 buns, nothing reserved.
        checkpoint("Start", api: api, beef: Stock("5.000", "0", "5.000"), buns: Stock("10", "0", "10"))

        // Pair this device for Grill and Assembly, as a manager would from Devices.
        let stations = try api.stations()
        let code = try api.pairingCode(label: "Line tablet", mode: "station", stationIds: [try XCTUnwrap(stations["Grill"]), try XCTUnwrap(stations["Assembly"])])
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        capture("01-welcome")
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list on the paired device", timeout: 40)
        capture("02-paired-locked")
        unlock(Fixtures.grill)
        waitFor(element("lock-device"), "the station board", timeout: 40)
        Conductor.signal("line-unlocked")
        Conductor.wait(for: "pass-ready")

        // 1. Held: two burgers ordered, nothing released to the kitchen.
        let orderId = try api.posSendTicket(ticket: ticket, table: "12", items: [["catalogId": "itm_burger", "qty": "2", "hold": "HOLD", "mods": [], "note": "No onions"]])
        // The pass sees the held ticket arrive on its own. A station is shown work only once the
        // POS releases it, so this board stays empty and nothing can be started.
        Conductor.wait(for: "pass-saw-held")
        XCTAssertTrue(element("board-empty").exists, "A station has nothing to do while the ticket is held")
        XCTAssertFalse(element("ticket-\(ticket)").exists, "A held ticket is not station work yet")
        XCTAssertFalse(element("start-\(ticket)-1").exists, "A held ticket cannot be started")
        checkpoint("Held", api: api, beef: Stock("5.000", "0", "5.000"), buns: Stock("10", "0", "10"))
        capture("03-station-held")

        // 2. Both released by the POS. The station updates on its own.
        // Two identical burgers are one row with one Start. Opening the row shows each burger.
        try api.posAction(orderId, ["action": "fire_all"])
        waitFor(element("start-group-\(ticket)-1"), "one Start for both burgers, without refreshing", timeout: 60)
        XCTAssertTrue(element("totals-strip").exists, "The station shows what is still to make across its tickets")
        capture("04a-station-released-grouped")
        showEachPortion(ticket)
        waitFor(element("start-\(ticket)-1"), "Start for the first burger", timeout: 20)
        waitFor(element("start-\(ticket)-2"), "Start for the second burger", timeout: 20)
        checkpoint("Both released", api: api, beef: Stock("5.000", "0.300", "4.700"), buns: Stock("10", "2", "8"))
        capture("04-station-released")

        // The same POS delivery arriving again changes nothing.
        if let last = try api.posEvents().last?["id"] as? String {
            try api.post("/dev/simpos/events/\(last)/resend")
            Thread.sleep(forTimeInterval: 3)
        }
        checkpoint("Same POS delivery replayed", api: api, beef: Stock("5.000", "0.300", "4.700"), buns: Stock("10", "2", "8"))

        // 3. Grill starts the first burger: its stock is used once, now.
        tap("start-\(ticket)-1")
        waitFor(element("ready-\(ticket)-1"), "the first burger cooking on Grill", timeout: 30)
        checkpoint("First started", api: api, beef: Stock("4.850", "0.150", "4.700"), buns: Stock("9", "1", "8"))
        capture("05-station-cooking")

        // 4. Assembly starts the same burger: no second deduction.
        lockDevice()
        unlock(Fixtures.assembly)
        waitFor(element("start-group-\(ticket)-1"), "Assembly’s own work for both burgers", timeout: 40)
        showEachPortion(ticket)
        tap("start-\(ticket)-1")
        waitFor(element("ready-\(ticket)-1"), "the first burger in progress at Assembly", timeout: 30)
        checkpoint("Assembly starts the same burger", api: api, beef: Stock("4.850", "0.150", "4.700"), buns: Stock("9", "1", "8"))

        // 5. Second burger started (by Assembly first): reservation becomes use.
        // With both in progress they are one row again, with one Ready for both.
        tap("start-\(ticket)-2")
        waitFor(element("ready-group-\(ticket)-1"), "both burgers in progress at Assembly", timeout: 30)
        checkpoint("Second started", api: api, beef: Stock("4.700", "0", "4.700"), buns: Stock("8", "0", "8"))

        // The app can be closed and reopened mid-service without losing its place.
        app.terminate()
        launch(reset: false)
        waitFor(element("ready-group-\(ticket)-1"), "the same work after reopening the app", timeout: 150)
        capture("06-station-after-relaunch")

        // 6. Grill finishes both. Assembly is still working, so the order cannot be handed off.
        lockDevice()
        unlock(Fixtures.grill)
        waitFor(element("ready-\(ticket)-1"), "Grill’s first burger", timeout: 40)
        tap("start-\(ticket)-2")
        // One Ready for the row marks both burgers, each as its own action.
        tap("ready-group-\(ticket)-1", timeout: 30)
        waitFor(element("done-group-\(ticket)-1"), "both burgers ready at Grill", timeout: 40)
        checkpoint("Grill ready, Assembly not", api: api, beef: Stock("4.700", "0", "4.700"), buns: Stock("8", "0", "8"))
        Conductor.signal("grill-ready")
        Conductor.wait(for: "pass-saw-blocked")

        // 7. Assembly finishes. Now the pass can hand off, once.
        lockDevice()
        unlock(Fixtures.assembly)
        // Assembly finishes them one at a time, from the opened row.
        waitFor(element("ready-group-\(ticket)-1"), "Assembly’s two burgers", timeout: 40)
        showEachPortion(ticket)
        tap("ready-\(ticket)-1")
        waitFor(element("done-\(ticket)-1"), "the first burger ready at Assembly", timeout: 30)
        tap("ready-\(ticket)-2")
        waitFor(element("done-group-\(ticket)-1"), "both burgers ready at Assembly", timeout: 30)
        Conductor.signal("all-ready")
        Conductor.wait(for: "first-handoff")
        checkpoint("Both ready and handed off once", api: api, beef: Stock("4.700", "0", "4.700"), buns: Stock("8", "0", "8"))
        waitUntil("the handed-off ticket leaves the station", timeout: 40) { !self.element("ticket-\(ticket)").exists }
        capture("07-station-clear-after-handoff")

        // 8. One authorized replacement after handoff: reserved again, not yet used.
        Conductor.wait(for: "replacement-open")
        let start = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "start-\(ticket)-")).firstMatch
        waitFor(start, "the replacement burger, without refreshing", timeout: 60)
        checkpoint("Replacement released", api: api, beef: Stock("4.700", "0.150", "4.550"), buns: Stock("8", "1", "7"))
        capture("08-station-replacement")

        // 9. Replacement started, finished by both stations.
        start.tap()
        let ready = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "ready-\(ticket)-")).firstMatch
        waitFor(ready, "the replacement in progress at Assembly", timeout: 30)
        checkpoint("Replacement started", api: api, beef: Stock("4.550", "0", "4.550"), buns: Stock("7", "0", "7"))
        ready.tap()
        waitFor(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "done-\(ticket)-")).firstMatch, "the replacement ready at Assembly", timeout: 30)
        lockDevice()
        unlock(Fixtures.grill)
        waitFor(start, "Grill’s task for the replacement", timeout: 40)
        start.tap()
        waitFor(ready, "the replacement cooking on Grill", timeout: 30)
        ready.tap()
        Conductor.signal("replacement-ready")
        Conductor.wait(for: "second-handoff")
        checkpoint("Replacement handed off", api: api, beef: Stock("4.550", "0", "4.550"), buns: Stock("7", "0", "7"))

        // Final state on the server: one sale, two runs, two handoffs, three portions that used stock.
        let detail = try XCTUnwrap(try api.order(reference: ticket), "Order \(ticket) not found")
        let runs = (detail["runs"] as? [[String: Any]]) ?? []
        let handoffs = (detail["handoffs"] as? [[String: Any]]) ?? []
        let attempts = runs.flatMap { ($0["attempts"] as? [[String: Any]]) ?? [] }
        let consumed = attempts.filter { $0["consumed"] as? Bool == true }
        XCTAssertEqual(runs.count, 2, "one original run and one replacement run")
        XCTAssertEqual(handoffs.count, 2, "each run handed off exactly once")
        XCTAssertEqual(consumed.count, 3, "three portions used stock")
        for attempt in consumed {
            let movements = (attempt["movements"] as? [[String: Any]]) ?? []
            XCTAssertEqual(movements.count, 2, "each started portion moved beef and buns once")
            XCTAssertTrue(movements.allSatisfy { ($0["actor"] as? String)?.isEmpty == false }, "every movement names who caused it")
        }
        let matching = ((try api.get("/orders?q=\(ticket)&limit=20")["orders"] as? [[String: Any]]) ?? []).filter { $0["displayReference"] as? String == ticket }
        XCTAssertEqual(matching.count, 1, "one commercial sale")

        // 10. The owner follows the trail in the app: balance → ticket → portion → movement → person.
        lockDevice()
        // Removing a pairing takes the PIN of someone who manages devices.
        // On a compact phone this is a lazy row below the staff list.
        scroll(to: element("forget-device"), "Remove pairing on the locked screen")
        tap("forget-device")
        tap("unpair-person-\(Fixtures.owner.name)")
        scroll(to: element("unpair-pin"), "the owner PIN on Remove pairing")
        enterPin(Fixtures.owner.pin, into: "unpair-pin")
        tap("sheet-confirm")
        waitFor(element("signin-submit"), "the sign-in screen after removing the pairing", timeout: 40)
        signIn()
        openTab("Inventory")
        scroll(to: element("ingredient-Ground beef"), "the beef ingredient")
        tap("ingredient-Ground beef", timeout: 40)
        let onHand = waitFor(element("stock-on-hand"), "the on-hand figure", timeout: 30)
        XCTAssertTrue(onHand.label.contains("4.550"), "On hand should read 4.550 kg, saw “\(onHand.label)”")
        XCTAssertTrue(element("stock-reserved").label.contains("0.000"), "Reserved should read 0.000 kg, saw “\(element("stock-reserved").label)”")
        XCTAssertTrue(element("stock-available").label.contains("4.550"), "Available should read 4.550 kg")
        capture("09-owner-inventory-detail")
        // The history is under Details. It lists each use with its ticket; opening one leads to
        // the order and both handoffs.
        scroll(to: element("ingredient-details"), "Details on the ingredient")
        tap("ingredient-details")
        let usage = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'movement-consumption-'")).firstMatch
        scroll(to: usage, "a ticket use in the beef history")
        usage.tap()
        waitFor(app.navigationBars["#\(ticket)"], "the order behind that stock use", timeout: 30)
        scroll(to: app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Replacement handed off'")).firstMatch, "the second handoff in the order history")
        capture("10-owner-order-history")
    }
}

final class AcceptancePassDeviceTests: RelayUITestCase {
    func testAcceptanceA_PassDevice() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs both simulators: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let ticket = Fixtures.ticket

        // The owner authorizes this expediter to order replacements and decide on changed items.
        let members = (try api.get("/team")["members"] as? [[String: Any]]) ?? []
        let eli = try XCTUnwrap(members.first { $0["displayName"] as? String == Fixtures.expediter.name }?["membershipId"] as? String)
        try api.command("access.updateGrant", [
            "membershipId": eli,
            "permissions": ["expedite.view", "kitchen.view", "orders.view", "kitchen.handoff", "kitchen.resolve", "kitchen.remake"],
        ])

        // Serialize the initial keyboard and PIN work on a shared simulator host.
        // Both boards are live before the first order, including the held-ticket check.
        Conductor.wait(for: "line-unlocked")
        let code = try api.pairingCode(label: "Pass tablet", mode: "expediter")
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        unlock(Fixtures.expediter)
        waitFor(element("lock-device"), "the pass board", timeout: 40)
        capture("01-pass-board")
        Conductor.signal("pass-ready")

        // Held ticket arrives on its own.
        waitFor(element("ticket-\(ticket)"), "the held ticket, without refreshing", timeout: 240)
        let readiness = element("readiness-\(ticket)")
        waitUntil("the ticket shows as held") { readiness.exists && readiness.label.contains("Held") }
        XCTAssertFalse(element("handoff-\(ticket)").exists, "A held ticket offers no handoff")
        capture("02-pass-held")
        Conductor.signal("pass-saw-held")

        // Grill is done, Assembly is not: the row says exactly what it is waiting for and the pass cannot hand off.
        Conductor.wait(for: "grill-ready")
        let burgers = element("each-\(ticket)-1")
        waitUntil("the row names Assembly as the only station it is waiting for", timeout: 60) {
            burgers.exists && burgers.label.contains("2 Burger") && burgers.label.contains("waiting for Assembly") && !burgers.label.contains("Grill")
        }
        XCTAssertTrue(readiness.label.contains("Being made"), "Food on its way is not a problem, saw “\(readiness.label)”")
        let handoff = element("handoff-\(ticket)")
        waitFor(handoff, "the Hand off button", timeout: 20)
        XCTAssertFalse(handoff.isEnabled, "Handoff must be unavailable while Assembly is unfinished")
        capture("03-pass-blocked-waiting-for-assembly")
        Conductor.signal("pass-saw-blocked")

        // Everything ready: hand off once.
        Conductor.wait(for: "all-ready")
        waitUntil("handoff becomes available without refreshing", timeout: 90) { handoff.exists && handoff.isEnabled }
        capture("04-pass-ready")
        handoff.tap()
        // It stays in its place while Hand off can be undone, and can be replaced from there. Later it
        // leaves the live board and stays one tap away.
        waitUntil("the ticket shows as handed off", timeout: 40) { readiness.exists && readiness.label.contains("Handed off") }
        capture("05-pass-handed-off")
        Conductor.signal("first-handoff")
        showHandedOff()

        // One authorized replacement run after handoff.
        tap("replacement-\(ticket)", opening: "replacement-qty-\(burger)", timeout: 40)
        let stepper = waitFor(element("replacement-qty-\(burger)"), "the replacement quantity", timeout: 20)
        XCTAssertTrue(stepper.exists)
        type("Guest dropped the plate", into: "reason-field")
        // One burger. The sheet only allows confirming once a quantity and a reason are given,
        // which is also how the test knows the stepper took the tap.
        let confirm = element("sheet-confirm")
        let increment = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Increment' OR identifier CONTAINS[c] 'Increment'")).firstMatch
        if increment.waitForExistence(timeout: 5) { increment.tap() }
        if !confirm.isEnabled { stepper.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
        waitUntil("one replacement burger is selected", timeout: 10) { confirm.isEnabled }
        tap("sheet-confirm")
        waitUntil("the replacement is waiting on the stations", timeout: 60) { readiness.exists && readiness.label.contains("Being made") }
        capture("06-pass-replacement-open")
        Conductor.signal("replacement-open")

        // Replacement finished by both stations: hand off the second run.
        Conductor.wait(for: "replacement-ready")
        waitUntil("handoff becomes available for the replacement", timeout: 90) { handoff.exists && handoff.isEnabled }
        handoff.tap()
        showHandedOff()
        waitUntil("the replacement shows as handed off", timeout: 40) { readiness.exists && readiness.label.contains("Handed off") }
        let history = waitFor(element("handoffs-\(ticket)"), "the handoff history", timeout: 20)
        // Its own line comes once this Hand off can no longer be undone.
        waitUntil("the second handoff is listed", timeout: 60) { history.exists && history.label.contains("Replacement handed off") }
        XCTAssertTrue(history.label.contains("Handed off at"), "The original handoff should still be listed")
        capture("07-pass-handoff-history")
        Conductor.signal("second-handoff")
    }
}

/// U11 uses a fresh restaurant and the real worker, controlled only by the loopback test conductor.
final class MissingTicketManagerTests: RelayUITestCase {
    func testRetryIsNotDelivery() throws {
        let conductor = try XCTUnwrap(TestEnvironment.conductor)
        let api = try OwnerAPI()
        launch(reset: true)
        waitForFirstScreen()
        signIn()
        waitFor(element("today-completed"), "the manager's day", timeout: 60)
        Conductor.signal("manager-signed-in")
        Conductor.wait(for: "grill-listening")
        _ = try HTTP.send("POST", "\(conductor)/intake/pause")
        _ = try api.posSendTicket(ticket: "0407", table: "8", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
        _ = try HTTP.send("POST", "\(conductor)/intake/fail", timeout: 60)
        XCTAssertNil(try api.order(reference: "0407"))
        openTab("Setup")
        scroll(to: element("more-exceptions"), "Exceptions")
        tap("more-exceptions", opening: "retry-pos-job")
        XCTAssertTrue(element("pos-job-state").label.contains("Failed"))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '0407'")).firstMatch.exists, "The manager must know which order is missing")
        capture("u11-01-failed")
        tap("retry-pos-job")
        waitUntil("retry queued, with no second retry action") {
            self.element("pos-job-state").label == "Retry queued" && !self.element("retry-pos-job").exists
        }
        capture("u11-02-queued")
        XCTAssertNil(try api.order(reference: "0407"))
        checkpoint("Queued", api: api, beef: Stock("5.000", "0", "5.000"), buns: Stock("10", "0", "10"))
        Conductor.signal("retry-queued")
        Conductor.wait(for: "grill-still-empty")
        _ = try HTTP.send("POST", "\(conductor)/intake/fail", timeout: 60)
        waitFor(element("retry-pos-job"), "the same job needs review again", timeout: 45)
        tap("retry-pos-job")
        waitUntil("retry queued again") { self.element("pos-job-state").label == "Retry queued" }
        _ = try HTTP.send("POST", "\(conductor)/intake/resume")
        waitUntil("the confirmed update leaves the open list", timeout: 60) {
            self.app.staticTexts["No open exceptions"].exists || self.app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'No open exceptions'")).firstMatch.exists
        }
        let records = try api.get("/exceptions?status=resolved")["exceptions"] as? [[String: Any]]
        XCTAssertEqual(records?.filter { $0["resolution"] as? String == "reprocessed" && $0["jobState"] as? String == "succeeded" }.count, 1)
        capture("u11-03-confirmed")
        Conductor.wait(for: "grill-started")
        checkpoint("One start", api: api, beef: Stock("4.850", "0", "4.850"), buns: Stock("9", "0", "9"))
    }
}

final class MissingTicketKitchenTests: RelayUITestCase {
    func testOneTicketAppearsOnTheStation() throws {
        let api = try OwnerAPI()
        let grill = try XCTUnwrap(api.stations()["Grill"])
        Conductor.wait(for: "manager-signed-in")
        let code = try api.pairingCode(label: "Grill 407", mode: "station", stationIds: [grill])
        launch(reset: true)
        waitForFirstScreen()
        pair(code: code)
        unlock(Fixtures.grill)
        waitFor(element("lock-device"), "the grill board", timeout: 40)
        Conductor.signal("grill-listening")
        Conductor.wait(for: "retry-queued")
        XCTAssertFalse(element("start-0407-1").exists)
        capture("u11-04-waiting")
        Conductor.signal("grill-still-empty")
        waitFor(element("start-0407-1"), "the ticket arrives without refresh", timeout: 120)
        XCTAssertFalse(element("start-0407-2").exists)
        capture("u11-05-arrived")
        tap("start-0407-1", opening: "ready-0407-1")
        Conductor.signal("grill-started")
    }
}

import XCTest

/// The pass device through an outage, the background, a changed order and losing its access.
final class ReconnectTests: RelayUITestCase {
    func testOutageBackgroundChangedOrderAndRevocation() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let base = Int(Date().timeIntervalSince1970) % 1000
        let first = String(format: "8%03d", base)
        let second = String(format: "9%03d", base)
        let label = "Pass tablet \(base)"

        let code = try api.pairingCode(label: label, mode: "expediter")
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        unlock(Fixtures.expediter)
        waitFor(element("lock-device"), "the pass board", timeout: 40)

        // 1. The server goes away. The board says so and keeps what it had.
        let firstOrder = try api.posSendTicket(ticket: first, table: "7", items: [["catalogId": "itm_burger", "qty": "2", "hold": "NONE", "mods": []]])
        waitFor(element("ticket-\(first)"), "the first ticket", timeout: 60)
        try Conductor.stopAPI()
        let banner = waitFor(element("connection-banner"), "the reconnecting notice", timeout: 60)
        XCTAssertTrue(element("ticket-\(first)").exists, "The last known board stays visible while reconnecting")
        capture("01-reconnecting")
        print("Checkpoint Outage notice: \(banner.label)")

        // 2. The server returns. The board catches up on its own, including what it missed.
        try Conductor.startAPI()
        _ = try api.posSendTicket(ticket: second, table: "8", items: [["catalogId": "itm_fries", "qty": "1", "hold": "NONE", "mods": []]])
        waitFor(element("ticket-\(second)"), "the ticket sent after the outage, without refreshing", timeout: 90)
        waitUntil("the reconnecting notice clears", timeout: 60) { !self.element("connection-banner").exists }
        capture("02-reconnected")

        // 3. Background and foreground: changes made meanwhile are there on return.
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        try api.posAction(firstOrder, ["action": "set_table", "table": "21"])
        let line = try api.startFirstPortion(orderReference: first, station: "Grill", staff: Fixtures.grill)
        app.activate()
        waitUntil("the board shows work started while the app was in the background", timeout: 60) {
            self.element("readiness-\(first)").exists && self.element("readiness-\(first)").label.contains("Missing")
        }

        // 4. The POS changes a burger that is already cooking: the pass must decide, nothing is guessed.
        try api.posAction(firstOrder, ["action": "set_mods", "uid": line, "mods": [["id": "mod_gluten_free"]]])
        waitFor(element("change-\(first)"), "the changed-item notice", timeout: 60)
        capture("03-order-change-needs-decision")
        let keep = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'decision-' AND identifier ENDSWITH %@", first)).firstMatch
        waitFor(keep, "a decision button", timeout: 20)
        keep.tap()
        if element("reason-field").waitForExistence(timeout: 10) {
            type("Guest agreed to keep it as cooked", into: "reason-field")
        }
        tap("sheet-confirm")
        waitUntil("the change is resolved", timeout: 40) { !self.element("change-\(first)").exists }
        capture("04-order-change-resolved")

        // 5. A manager revokes this device. It loses access at once and says why.
        let devices = (try api.get("/devices")["devices"] as? [[String: Any]]) ?? []
        let deviceId = try XCTUnwrap(devices.first { $0["label"] as? String == label }?["id"] as? String)
        try api.command("access.revokeDevice", ["deviceId": deviceId])
        waitFor(element("access-notice"), "the notice that this device was removed", timeout: 60)
        XCTAssertFalse(element("ticket-\(first)").exists, "No kitchen data stays on screen after access is revoked")
        capture("05-device-revoked")

        // Reopening does not bring the access back.
        app.terminate()
        launch(reset: false)
        waitForFirstScreen("signin-submit", "the sign-in screen after reopening a revoked device")
        XCTAssertFalse(element("lock-device").exists)
    }
}

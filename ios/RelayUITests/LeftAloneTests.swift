import XCTest

/// A station screen that nobody touched for 15 minutes. It keeps its tickets and new ones still
/// arrive. The next step asks for a PIN over the board, and is carried out only after it.
final class LeftAloneTests: RelayUITestCase {
    func testAScreenLeftAloneKeepsItsTicketsAndAsksForAPinAtTheNextStep() throws {
        try XCTSkipUnless(Conductor.isAvailable, "Needs the test conductor: run ./scripts/ios-test ui")
        let api = try OwnerAPI()
        let stamp = Int(Date().timeIntervalSince1970) % 100
        let ticket = String(format: "5%02d1", stamp), later = String(format: "5%02d2", stamp)
        let device = "Left alone \(stamp)"
        let burger: [[String: Any]] = [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]]
        let code = try api.pairingCode(label: device, mode: "station", stationIds: [try XCTUnwrap(try api.stations()["Grill"])])
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        unlock(Fixtures.grill)
        _ = try api.posSendTicket(ticket: ticket, table: "3", items: burger)
        reveal("start-\(ticket)-1", "Start on ticket \(ticket)", timeout: 90)

        // Nobody is there for 15 minutes. A request on its way at that moment can still count as
        // somebody being there, so it is done a second time if the line does not come.
        let line = element("pin-line")
        for _ in 1 ... 2 where !line.exists {
            try Conductor.leaveAlone(device: device)
            _ = line.waitForExistence(timeout: 40)
        }
        let says = waitFor(line, "the line about the PIN", timeout: 5).label
        XCTAssertTrue(says.contains("The next step asks for a PIN"), "The line should say that a PIN is asked for, saw “\(says)”")
        _ = try api.posSendTicket(ticket: later, table: "4", items: burger)
        reveal("start-\(later)-1", "a new ticket on the screen left alone", timeout: 90)
        XCTAssertTrue(line.exists, "A new ticket is not somebody being there")
        capture("left-alone-01-new-ticket")
        try expectReadable("who-is-here", "The station and the name, with tickets under the bar")

        // Cancel: nothing was sent.
        press(reveal("start-\(ticket)-1", "Start on ticket \(ticket)"))
        waitFor(app.navigationBars["Enter your PIN"], "the PIN over the board", timeout: 30)
        waitFor(element("staff-\(Fixtures.grill.name)"), "who is working", timeout: 30)
        capture("left-alone-02-pin")
        tap("pin-cancel")
        waitUntil("the PIN closes", timeout: 20) { !self.element("pin-cancel").exists }
        waitFor(line, "the board, still asking for a PIN", timeout: 10)
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(try api.task(orderReference: ticket, station: "Grill")["state"] as? String, "queued", "Cancel starts nothing")

        // The PIN: the Start that was tapped is carried out, on that ticket and no other.
        press(reveal("start-\(ticket)-1", "Start, as before"))
        unlock(Fixtures.grill)
        waitUntil("the Start that was tapped is on the server", timeout: 40) {
            (try? api.task(orderReference: ticket, station: "Grill"))?["state"] as? String == "preparing"
        }
        XCTAssertEqual(try api.task(orderReference: ticket, station: "Grill")["startedBy"] as? String, Fixtures.grill.name)
        XCTAssertEqual(try api.task(orderReference: later, station: "Grill")["state"] as? String, "queued", "The other ticket was not touched")
        waitUntil("the line about the PIN goes away", timeout: 30) { !line.exists }
        reveal("ready-\(ticket)-1", "Ready on ticket \(ticket)")
        capture("left-alone-03-started")
        try expectReadable("who-is-here", "The station and the name after a step")
    }
}

import XCTest

/// A cook taps Start on the wrong ticket and takes it back, and later a Ready.
///
/// Undo is offered for 30 seconds to the person who tapped Start. The test follows the stock:
/// a Start uses the beef, the undo returns exactly that much, starting again uses it once, and
/// after 30 seconds the offer is gone.
final class UndoStartTests: RelayUITestCase {
    func testACookTakesBackAStartTappedByMistake() throws {
        let api = try OwnerAPI()
        let before = try beef(api)
        let stations = try api.stations()
        let stamp = Int(Date().timeIntervalSince1970) % 100
        let code = try api.pairingCode(label: "Undo check \(stamp)", mode: "station", stationIds: [try XCTUnwrap(stations["Grill"])])
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        unlock(Fixtures.grill)

        // The offer lasts 30 seconds by the server's clock. A simulator on a busy runner can take
        // longer than that to find a button, so a ticket whose offer ran out before the tap is
        // left started and the next ticket is used. How many it took is in the checkpoints.
        var ticket = ""
        var stillStarted = Decimal(0)
        var undone = false
        for attempt in 1 ... 3 where !undone {
            ticket = String(format: "7%02d%d", stamp, attempt)
            _ = try api.posSendTicket(ticket: ticket, table: "4", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
            let start = reveal("start-\(ticket)-1", "Start for the burger on ticket \(ticket)", timeout: 90)
            try expectBeef(api, used: stillStarted, from: before, "ticket \(ticket) released, nothing started")
            press(start)
            let undo = element("undo-\(ticket)-1")
            if undo.waitForExistence(timeout: 20) {
                XCTAssertTrue(undo.label.contains("Undo"), "The button should say Undo, saw “\(undo.label)”")
                if attempt == 1 { capture("undo-01-offered") }
                try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "ticket \(ticket) started")
                // The offer can run out between seeing the button and tapping it.
                if undo.exists { press(undo) }
                undone = element("start-\(ticket)-1").waitForExistence(timeout: 25)
            }
            if !undone {
                // A tap that reached the server too late is refused with a message; close it
                // so the next ticket can be tried.
                if app.alerts.firstMatch.exists { app.alerts.buttons.firstMatch.tap() }
                stillStarted += Decimal(string: "0.150")!
                checkpoints.append("Ticket \(ticket): the 30 seconds ran out before the simulator tapped Undo; it stays started")
            }
        }
        XCTAssertTrue(undone, "Undo was never tapped in time on three tickets; see the checkpoints")
        capture("undo-02-taken-back")
        try expectBeef(api, used: stillStarted, from: before, "Start undone on ticket \(ticket): the beef is back")

        // Starting again uses the beef once.
        press(waitFor(element("start-\(ticket)-1"), "Start again on ticket \(ticket)", timeout: 20))
        waitFor(element("ready-\(ticket)-1"), "the burger cooking", timeout: 40)
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "started again: one portion, not two and not none")

        // After 30 seconds the Start stands and the offer is gone.
        waitUntil("the Undo offer to end 30 seconds after Start", timeout: 60) { !self.element("undo-\(ticket)-1").exists }
        XCTAssertTrue(element("ready-\(ticket)-1").exists, "Ready stays once Undo is gone")
        capture("undo-03-offer-ended")
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "the offer ended: the Start stands")

        // Ready is taken back in the same place, and moves no stock. When the 30 seconds run out
        // before the tap, "Not ready" stands there and does the same.
        press(element("ready-\(ticket)-1"))
        let undoReady = element("undo-ready-\(ticket)-1")
        waitFor(undoReady, "Undo after Ready", timeout: 25)
        XCTAssertTrue(undoReady.label.contains("Undo Ready"), "The button should say what it undoes, saw “\(undoReady.label)”")
        capture("undo-04-ready-offered")
        press(undoReady)
        if !element("ready-\(ticket)-1").waitForExistence(timeout: 25) {
            if app.alerts.firstMatch.exists { app.alerts.buttons.firstMatch.tap() }
            checkpoints.append("Ticket \(ticket): the 30 seconds ran out before the simulator tapped Undo after Ready; Not ready was used")
            tap("recall-\(ticket)-1", timeout: 40)
            waitFor(element("ready-\(ticket)-1"), "the burger cooking again", timeout: 25)
        }
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "Ready undone: the burger is still the same one")
    }

    private func beef(_ api: OwnerAPI) throws -> Decimal {
        try XCTUnwrap(Decimal(string: try api.stock("Ground beef").onHand, locale: Locale(identifier: "en_US_POSIX")), "Ground beef on hand is not a number")
    }

    private func expectBeef(_ api: OwnerAPI, used: Decimal, from before: Decimal, _ label: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let expected = before - used
        var observed = try beef(api)
        let deadline = Date().addingTimeInterval(25)
        while observed != expected, Date() < deadline {
            Thread.sleep(forTimeInterval: 0.5)
            observed = try beef(api)
        }
        let text = "Checkpoint \(label): ground beef on hand \(observed), expected \(expected)"
        checkpoints.append(text)
        print(text)
        XCTAssertEqual(observed, expected, "Ground beef on hand at “\(label)”", file: file, line: line)
    }
}

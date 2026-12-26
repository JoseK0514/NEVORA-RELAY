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
        // left started and the next ticket is used. How many it took is in the checkpoints. A tap
        // made in time must work: `pressUndo` fails the test otherwise.
        var ticket = ""
        var stillStarted = Decimal(0)
        var undone = false
        for attempt in 1 ... 3 where !undone {
            ticket = String(format: "7%02d%d", stamp, attempt)
            _ = try api.posSendTicket(ticket: ticket, table: "4", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
            let start = reveal("start-\(ticket)-1", "Start for the burger on ticket \(ticket)", timeout: 90)
            try expectBeef(api, used: stillStarted, from: before, "ticket \(ticket) released, nothing started")
            let step = place(of: start, on: ticket)
            press(start)
            let undo = element("undo-\(ticket)-1")
            if undo.waitForExistence(timeout: 20) {
                XCTAssertTrue(undo.label.contains("Undo"), "The button should say Undo, saw “\(undo.label)”")
                if attempt == 1 { capture("undo-01-offered") }
                expectSamePlace(element("ready-\(ticket)-1"), on: ticket, as: step, "Ready, with Undo offered, where Start was")
                XCTAssertLessThanOrEqual(undo.frame.maxY, element("ready-\(ticket)-1").frame.minY, "Undo is above Ready, not beside it")
                try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "ticket \(ticket) started")
                undone = try pressUndo(undo, "Start on ticket \(ticket)",
                                       done: { OwnerAPI.time(try api.task(orderReference: ticket, station: "Grill")["startedAt"]) },
                                       undone: { try api.task(orderReference: ticket, station: "Grill")["state"] as? String == "queued" }) == .undone
            } else {
                checkpoints.append("Ticket \(ticket): Undo was not seen within 20 s")
            }
            if !undone { stillStarted += Decimal(string: "0.150")! }
        }
        XCTAssertTrue(undone, "Undo was never tapped in time on three tickets; see the checkpoints")
        capture("undo-02-taken-back")
        try expectBeef(api, used: stillStarted, from: before, "Start undone on ticket \(ticket): the beef is back")

        // Starting again uses the beef once.
        press(waitFor(element("start-\(ticket)-1"), "Start again on ticket \(ticket)", timeout: 20))
        let cooking = waitFor(element("ready-\(ticket)-1"), "the burger cooking", timeout: 40)
        let step = place(of: cooking, on: ticket)
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "started again: one portion, not two and not none")

        // After 30 seconds the Start stands and the offer is gone.
        waitUntil("the Undo offer to end 30 seconds after Start", timeout: 60) { !self.element("undo-\(ticket)-1").exists }
        XCTAssertTrue(element("ready-\(ticket)-1").exists, "Ready stays once Undo is gone")
        expectSamePlace(element("ready-\(ticket)-1"), on: ticket, as: step, "Ready once Undo is gone")
        capture("undo-03-offer-ended")
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "the offer ended: the Start stands")

        // Ready is taken back in the same place, and moves no stock. When the 30 seconds run out
        // before the tap, "Not ready" stands there and does the same.
        var ready = UndoResult.unclear
        for _ in 1 ... 3 where ready == .unclear {
            press(element("ready-\(ticket)-1"))
            let undoReady = element("undo-ready-\(ticket)-1")
            waitFor(undoReady, "Undo after Ready", timeout: 25)
            XCTAssertTrue(undoReady.label.contains("Undo Ready"), "The button should say what it undoes, saw “\(undoReady.label)”")
            capture("undo-04-ready-offered")
            XCTAssertEqual(element("ticket-\(ticket)").frame.height, step.ticketHeight, accuracy: 1, "The ticket is as high with the word Ready as with the button")
            ready = try pressUndo(undoReady, "Ready on ticket \(ticket)",
                                  done: { OwnerAPI.time(try api.task(orderReference: ticket, station: "Grill")["readyAt"]) },
                                  undone: { try api.task(orderReference: ticket, station: "Grill")["state"] as? String == "preparing" })
            if ready != .undone { tap("recall-\(ticket)-1", timeout: 40) }
            waitFor(element("ready-\(ticket)-1"), "the burger cooking again", timeout: 25)
        }
        XCTAssertNotEqual(ready, .unclear, "Three times nobody can say whether Undo after Ready was tapped in time; see the checkpoints")
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "Ready undone: the burger is still the same one")
    }

    /// Where a dish's button is on its ticket. The board itself may scroll.
    private struct Place {
        let button: CGRect
        let ticketHeight: CGFloat
    }

    private func place(of button: XCUIElement, on ticket: String) -> Place {
        let card = element("ticket-\(ticket)").frame
        return Place(button: button.frame.offsetBy(dx: -card.minX, dy: -card.minY), ticketHeight: card.height)
    }

    private func expectSamePlace(_ button: XCUIElement, on ticket: String, as before: Place, _ what: String, line: UInt = #line) {
        let now = place(of: button, on: ticket)
        XCTAssertEqual(now.button.minX, before.button.minX, accuracy: 1, "\(what): from the left", line: line)
        XCTAssertEqual(now.button.minY, before.button.minY, accuracy: 1, "\(what): from the top", line: line)
        XCTAssertEqual(now.button.width, before.button.width, accuracy: 1, "\(what): width", line: line)
        XCTAssertEqual(now.button.height, before.button.height, accuracy: 1, "\(what): height", line: line)
        XCTAssertEqual(now.ticketHeight, before.ticketHeight, accuracy: 1, "\(what): the ticket's height", line: line)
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

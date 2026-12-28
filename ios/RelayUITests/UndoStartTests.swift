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
            let step = try place(of: start, on: ticket)
            press(start)
            let undo = element("undo-\(ticket)-1")
            if undo.waitForExistence(timeout: 20) {
                XCTAssertTrue(undo.label.contains("Undo"), "The button should say Undo, saw “\(undo.label)”")
                if attempt == 1 { capture("undo-01-offered") }
                try expectSamePlace(element("ready-\(ticket)-1"), on: ticket, as: step, "Ready, with Undo offered, where Start was")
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
        let step = try place(of: cooking, on: ticket)
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "started again: one portion, not two and not none")

        // After 30 seconds the Start stands and the offer is gone.
        waitUntil("the Undo offer to end 30 seconds after Start", timeout: 60) { !self.element("undo-\(ticket)-1").exists }
        XCTAssertTrue(element("ready-\(ticket)-1").exists, "Ready stays once Undo is gone")
        try expectSamePlace(element("ready-\(ticket)-1"), on: ticket, as: step, "Ready once Undo is gone")
        capture("undo-03-offer-ended")
        try expectBeef(api, used: stillStarted + Decimal(string: "0.150")!, from: before, "the offer ended: the Start stands")

        // Ready is taken back in the same place, and moves no stock. When the 30 seconds run out
        // before the tap, "Undo Ready" stands there and does the same.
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

    /// At the largest text every portion of a row says which one it is, above its own full step, and a step
    /// is for that portion alone. Undo has a line of its own that stays when the time to undo is over.
    func testAtTheLargestTextEachPortionHasItsNumberAndItsOwnStep() throws {
        let api = try OwnerAPI()
        let ticket = String(format: "5%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "3", items: [["catalogId": "itm_burger", "qty": "3", "hold": "NONE", "mods": []]])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        let code = try api.pairingCode(label: "Large text \(ticket)", mode: "station", stationIds: [try XCTUnwrap(try api.stations()["Grill"])])
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        unlock(Fixtures.grill)
        waitFor(element("who-is-here"), "the station", timeout: 60)
        // The same cook goes on, with the largest text.
        app.terminate()
        launch(reset: false, extraArguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        waitFor(element("who-is-here"), "the station at the largest text size", timeout: 120)

        let start = element("start-group-\(ticket)-1")
        scroll(to: start, "one Start for three burgers", maxSwipes: 30)
        // A sliver above the home indicator can already be hittable.
        if !app.frame.contains(start.frame), !start.frame.isEmpty { _ = dragTowards(start) }
        let step = try place(of: start, on: ticket)
        press(start)
        let ready = waitFor(element("ready-group-\(ticket)-1"), "three burgers cooking", timeout: 40)
        try expectSamePlace(ready, on: ticket, as: step, "Ready where Start was")
        let undo = element("undo-group-\(ticket)-1")
        if undo.waitForExistence(timeout: 5) {
            XCTAssertGreaterThanOrEqual(undo.frame.minY, ready.frame.maxY, "Undo is under Ready, not beside it")
            capture("undo-10-largest-text")
        }
        waitUntil("the time to undo is over", timeout: 60) { !undo.exists }
        try expectSamePlace(ready, on: ticket, as: step, "Ready once Undo is gone")

        scroll(to: element("each-\(ticket)-1"), "the row that opens")
        press(element("each-\(ticket)-1"))
        let third = waitFor(element("ready-\(ticket)-3"), "Ready for the third burger", timeout: 40)
        scroll(to: third, "Ready for the third burger")
        let card = element("ticket-\(ticket)")
        for number in 1 ... 3 {
            let heading = card.staticTexts["Portion \(number)"].firstMatch
            let own = element("ready-\(ticket)-\(number)")
            XCTAssertTrue(heading.exists && own.exists, "Portion \(number) and its Ready")
            XCTAssertLessThanOrEqual(heading.frame.maxY, own.frame.minY, "The number stands above its Ready")
            XCTAssertEqual(own.frame.width, step.button.width, accuracy: 1, "Ready is as wide as the ticket allows")
            if number > 1 { XCTAssertGreaterThan(heading.frame.minY, element("ready-\(ticket)-\(number - 1)").frame.maxY, "Portion \(number) begins after the one before") }
        }
        capture("undo-11-largest-text-portions")
        press(third)
        func states() -> [Int: String] {
            let runs = ((try? api.order(reference: ticket))?["runs"] as? [[String: Any]]) ?? []
            let attempts = runs.flatMap { ($0["attempts"] as? [[String: Any]]) ?? [] }
            return Dictionary(attempts.compactMap { one -> (Int, String)? in
                let grill = (one["tasks"] as? [[String: Any]])?.first { $0["stationLabel"] as? String == "Grill" }
                return (one["portionNo"] as? Int).flatMap { number in (grill?["state"] as? String).map { (number, $0) } }
            }) { first, _ in first }
        }
        waitUntil("the third burger is ready", timeout: 40) { states()[3] == "ready" }
        XCTAssertEqual(states(), [1: "preparing", 2: "preparing", 3: "ready"], "Only the third")
        capture("undo-12-largest-text-one-ready")
    }

    /// Where a dish's button is on its ticket. The board itself may scroll.
    private struct Place {
        let button: CGRect
        let ticketHeight: CGFloat

        init?(button: CGRect, ticket: CGRect) {
            for frame in [button, ticket] {
                guard !frame.isEmpty, !frame.isInfinite, frame.minX.isFinite, frame.minY.isFinite,
                      frame.maxX.isFinite, frame.maxY.isFinite else { return nil }
            }
            self.button = button.offsetBy(dx: -ticket.minX, dy: -ticket.minY)
            ticketHeight = ticket.height
        }
    }

    func testTicketMeasurementRejectsMissingFramesAndPreservesMovement() throws {
        let card = CGRect(x: 8, y: -160, width: 346, height: 1300)
        let step = CGRect(x: 22, y: 560, width: 318, height: 94)
        for invalid in [CGRect.null, .zero, .infinite] {
            XCTAssertNil(Place(button: invalid, ticket: card))
            XCTAssertNil(Place(button: step, ticket: invalid))
        }
        let measured = try XCTUnwrap(Place(button: step, ticket: card))
        XCTAssertEqual(measured.button, CGRect(x: 14, y: 720, width: 318, height: 94))
        let moved = try XCTUnwrap(Place(button: step.offsetBy(dx: 2, dy: 0), ticket: card))
        XCTAssertEqual(moved.button.minX - measured.button.minX, 2)
    }

    private func place(of button: XCUIElement, on ticket: String, line: UInt = #line) throws -> Place {
        let card = element("ticket-\(ticket)")
        // During Start → Ready, XCTest can report existence before it returns a frame.
        // Take the first measurable pair, without waiting for a particular position.
        var measured: Place?
        waitUntil("the step and ticket \(ticket) have usable frames", timeout: 8, line: line) {
            measured = Place(button: button.frame, ticket: card.frame)
            return measured != nil
        }
        return try XCTUnwrap(measured, line: line)
    }

    private func expectSamePlace(_ button: XCUIElement, on ticket: String, as before: Place, _ what: String, line: UInt = #line) throws {
        let now = try place(of: button, on: ticket, line: line)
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

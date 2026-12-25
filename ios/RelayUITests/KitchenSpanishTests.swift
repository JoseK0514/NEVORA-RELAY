import XCTest

/// The station screen in Spanish, and a cook reporting a dropped burger from their own device.
///
/// The app is started with Spanish as the device language. The test reads the words on the
/// buttons, then follows the stock through a mistake: two burgers started, one dropped and
/// started again is three portions of beef, never four.
final class KitchenSpanishTests: RelayUITestCase {
    private let spanish = ["-AppleLanguages", "(es)", "-AppleLocale", "es_US"]

    func testACookReadsSpanishAndReportsADroppedBurger() throws {
        let api = try OwnerAPI()
        let ticket = String(format: "6%03d", Int(Date().timeIntervalSince1970) % 1000)
        let before = try beef(api)
        _ = try api.posSendTicket(ticket: ticket, table: "9", items: [
            ["catalogId": "itm_burger", "qty": "2", "hold": "NONE", "mods": []],
        ])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }

        let stations = try api.stations()
        let code = try api.pairingCode(label: "Spanish check \(ticket)", mode: "station", stationIds: [try XCTUnwrap(stations["Grill"])])
        launch(reset: true, extraArguments: spanish)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        capture("es-00-who-is-working")
        unlock(Fixtures.grill)

        // Two identical burgers: one row, one button, in Spanish.
        let start = reveal("start-group-\(ticket)-1", "one Start for both burgers", timeout: 90)
        XCTAssertTrue(start.label.contains("Empezar"), "Start should read in Spanish, saw “\(start.label)”")
        waitFor(element("totals-strip"), "the totals across open tickets")
        let title = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Por hacer")).firstMatch
        XCTAssertTrue(title.exists, "The totals strip should be titled in Spanish")
        capture("es-01-station")
        XCTAssertEqual(try beef(api), before, "Nothing is used before anyone starts")

        press(start)
        let ready = waitFor(element("ready-group-\(ticket)-1"), "both burgers cooking", timeout: 40)
        XCTAssertTrue(ready.label.contains("listo"), "Ready should read in Spanish, saw “\(ready.label)”")
        try expectBeef(api, used: "0.300", from: before, "two burgers started")

        // One of them is dropped. The cook says so from the same row.
        press(waitFor(element("each-\(ticket)-1"), "the row that opens to show each burger"))
        tap("mistake-\(ticket)-1", timeout: 20)
        let dropped = waitFor(element("mistake-choice-dropped"), "the choices for what went wrong", timeout: 20)
        XCTAssertTrue(dropped.label.contains("Se cayó"), "Dropped should read in Spanish, saw “\(dropped.label)”")
        capture("es-02-report-a-mistake")
        press(dropped)

        // The dropped burger stays used. Its remake is waiting and has used nothing yet.
        let remake = waitFor(element("start-\(ticket)-1"), "the remake waiting to be started", timeout: 40)
        waitFor(element("ready-\(ticket)-2"), "the other burger still cooking", timeout: 20)
        capture("es-03-remake-waiting")
        try expectBeef(api, used: "0.300", from: before, "one reported as dropped, remake not started")

        press(remake)
        waitFor(element("ready-\(ticket)-1"), "the remake cooking", timeout: 40)
        try expectBeef(api, used: "0.450", from: before, "the remake started: three portions, never four")
        capture("es-04-remake-cooking")
    }

    private func beef(_ api: OwnerAPI) throws -> Decimal {
        try XCTUnwrap(Decimal(string: try api.stock("Ground beef").onHand, locale: Locale(identifier: "en_US_POSIX")), "Ground beef on hand is not a number")
    }

    private func expectBeef(_ api: OwnerAPI, used: String, from before: Decimal, _ label: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let expected = before - (Decimal(string: used, locale: Locale(identifier: "en_US_POSIX")) ?? 0)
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

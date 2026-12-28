import Foundation
import XCTest

/// Synthetic accounts created by `backend/scripts/seed.ts`. They exist only in the local development database.
enum Fixtures {
    static let ownerEmail = "owner@harbor.example.test"
    static let password = "relay-demo-2026"
    static let owner = (name: "Olivia Owner", pin: "9051")
    static let grill = (name: "Gary Grill", pin: "4827")
    static let assembly = (name: "Ana Assembly", pin: "5913")
    static let fryer = (name: "Fay Fryer", pin: "3608")
    static let expediter = (name: "Eli Expediter", pin: "7306")
    static let ticket = "0101"
}

enum TestEnvironment {
    static var apiBase: String { ProcessInfo.processInfo.environment["RELAY_API_BASE_URL"] ?? "http://127.0.0.1:4310" }
    static var conductor: String? { ProcessInfo.processInfo.environment["RELAY_CONDUCTOR_URL"] }
    /// The same API behind a proxy that can lose requests; see `Faults`.
    static var proxy: String? { ProcessInfo.processInfo.environment["RELAY_PROXY_URL"] }
}

struct HTTPFailure: LocalizedError, CustomStringConvertible {
    let status: Int
    let body: String
    var description: String { "HTTP \(status): \(body)" }
    /// What a failed test prints. Without it that is only "error 1".
    var errorDescription: String? { description }
}

/// Blocking JSON-over-HTTP for tests.
enum HTTP {
    static func send(_ method: String, _ url: String, token: String? = nil, body: Any? = nil, headers: [String: String] = [:], timeout: TimeInterval = 30) throws -> Any {
        var request = URLRequest(url: URL(string: url)!)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let done = DispatchSemaphore(value: 0)
        var result: Result<Any, Error> = .failure(HTTPFailure(status: 0, body: "no response"))
        let task = URLSession.shared.dataTask(with: request) { data, response, error in
            defer { done.signal() }
            if let error {
                result = .failure(error)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let data = data ?? Data()
            guard (200 ..< 300).contains(status) else {
                result = .failure(HTTPFailure(status: status, body: String(decoding: data, as: UTF8.self)))
                return
            }
            result = .success((try? JSONSerialization.jsonObject(with: data)) ?? [String: Any]())
        }
        task.resume()
        done.wait()
        return try result.get()
    }
}

/// The API as the restaurant's owner. Used to play the POS (through the Simulated POS controls)
/// and to read results. The app under test is driven only through its interface.
final class OwnerAPI {
    let base = TestEnvironment.apiBase + "/api/v1"
    private(set) var token = ""
    private(set) var locationId = ""

    init(email: String = Fixtures.ownerEmail, password: String = Fixtures.password) throws {
        let signin = try HTTP.send("POST", "\(base)/auth/signin", body: ["email": email, "password": password]) as? [String: Any]
        token = signin?["token"] as? String ?? ""
        let session = try HTTP.send("GET", "\(base)/session", token: token) as? [String: Any]
        let business = (session?["businesses"] as? [[String: Any]])?.first
        locationId = ((business?["locations"] as? [[String: Any]])?.first?["id"] as? String) ?? ""
        guard !token.isEmpty, !locationId.isEmpty else { throw HTTPFailure(status: 0, body: "Sign-in as \(email) failed. Run ./scripts/dev-up first.") }
    }

    func setupNextStep() throws -> String? { try get("/setup")["nextStep"] as? String }
    func setupComplete() throws -> Bool { (try get("/setup")["complete"] as? Bool) ?? false }

    /// Starts the first portion of an order at a station, as that station's cook on their own
    /// paired device. Returns the Simulated POS id of the order's first line.
    func startFirstPortion(orderReference: String, station: String, staff: (name: String, pin: String)) throws -> String {
        try cookFirstPortion(orderReference: orderReference, station: station, staff: staff, steps: ["kitchen.startTask"])
        return "li_1"
    }

    /// Takes the first portion of an order through steps such as Start and Ready, as that station's
    /// cook on their own paired device.
    func cookFirstPortion(orderReference: String, station: String, staff: (name: String, pin: String), steps: [String]) throws {
        let stationId = try XCTUnwrap(try stations()[station], "No station named \(station)")
        let code = try pairingCode(label: "Test \(station) device \(orderReference)", mode: "station", stationIds: [stationId])
        let enrolled = try HTTP.send("POST", "\(base)/auth/devices/enroll", body: ["code": code]) as? [String: Any]
        let deviceToken = try XCTUnwrap(enrolled?["deviceToken"] as? String, "Pairing did not return a device token")
        let context = try HTTP.send("GET", "\(base)/auth/device", headers: ["X-Relay-Device": deviceToken]) as? [String: Any]
        let people = (context?["staff"] as? [[String: Any]]) ?? []
        let membershipId = try XCTUnwrap(people.first { $0["displayName"] as? String == staff.name }?["membershipId"] as? String, "\(staff.name) is not on that device")
        let unlocked = try HTTP.send("POST", "\(base)/auth/device/unlock", body: ["membershipId": membershipId, "pin": staff.pin], headers: ["X-Relay-Device": deviceToken]) as? [String: Any]
        let staffToken = try XCTUnwrap(unlocked?["token"] as? String, "Unlock did not return a session")
        for step in steps {
            try sendForFirstPortion(step, orderReference: orderReference, station: station, staffToken: staffToken, deviceToken: deviceToken)
        }
    }

    private func sendForFirstPortion(_ step: String, orderReference: String, station: String, staffToken: String, deviceToken: String) throws {
        let board = try HTTP.send("GET", "\(base)/locations/\(locationId)/board", token: staffToken, headers: ["X-Relay-Device": deviceToken]) as? [String: Any]
        let order = try XCTUnwrap(((board?["orders"] as? [[String: Any]]) ?? []).first { $0["displayReference"] as? String == orderReference }, "Order \(orderReference) is not on the \(station) board")
        let portion = try XCTUnwrap((order["portions"] as? [[String: Any]])?.first)
        let task = try XCTUnwrap((portion["tasks"] as? [[String: Any]])?.first { $0["mine"] as? Bool == true })
        _ = try HTTP.send("POST", "\(base)/locations/\(locationId)/commands", token: staffToken, body: [
            "commandId": UUID().uuidString.lowercased(),
            "type": step,
            "payload": [
                "taskId": task["id"] as? String ?? "",
                "expectedOrderVersion": order["version"] as? Int ?? 0,
                "expectedRunVersion": (order["run"] as? [String: Any])?["version"] as? Int ?? 0,
                "expectedAttemptVersion": portion["version"] as? Int ?? 0,
            ],
        ], headers: ["X-Relay-Device": deviceToken])
    }

    func get(_ path: String) throws -> [String: Any] {
        (try HTTP.send("GET", "\(base)/locations/\(locationId)\(path)", token: token) as? [String: Any]) ?? [:]
    }

    @discardableResult
    func post(_ path: String, _ body: [String: Any] = [:]) throws -> [String: Any] {
        (try HTTP.send("POST", "\(base)/locations/\(locationId)\(path)", token: token, body: body) as? [String: Any]) ?? [:]
    }

    @discardableResult
    func command(_ type: String, _ payload: [String: Any]) throws -> [String: Any] {
        try post("/commands", ["commandId": UUID().uuidString.lowercased(), "type": type, "payload": payload])
    }

    func stations() throws -> [String: String] {
        var result: [String: String] = [:]
        for station in (try get("/menu")["stations"] as? [[String: Any]]) ?? [] {
            if let label = station["label"] as? String, let id = station["id"] as? String { result[label] = id }
        }
        return result
    }

    /// Creates a one-time pairing code, as a manager would from Devices.
    func pairingCode(label: String, mode: String, stationIds: [String] = []) throws -> String {
        var payload: [String: Any] = ["label": label, "mode": mode]
        if mode == "station" { payload["stationIds"] = stationIds }
        let receipt = try command("access.createEnrollment", payload)
        let code = ((receipt["result"] as? [String: Any])?["shownOnce"] as? [String: Any])?["code"] as? String
        return try XCTUnwrap(code, "No pairing code returned")
    }

    func stock(_ name: String) throws -> Stock {
        let ingredients = (try get("/inventory")["ingredients"] as? [[String: Any]]) ?? []
        let row = try XCTUnwrap(ingredients.first { $0["name"] as? String == name }, "No ingredient named \(name)")
        return Stock(onHand: row["onHand"] as? String ?? "", reserved: row["reserved"] as? String ?? "", available: row["available"] as? String ?? "")
    }

    func order(reference: String) throws -> [String: Any]? {
        let rows = (try get("/orders?q=\(reference)&limit=20")["orders"] as? [[String: Any]]) ?? []
        guard let id = rows.first(where: { $0["displayReference"] as? String == reference })?["id"] as? String else { return nil }
        return try get("/orders/\(id)")
    }

    /// The first portion's task at a station, as the server has it now.
    func task(orderReference: String, station: String) throws -> [String: Any] {
        let runs = (try order(reference: orderReference)?["runs"] as? [[String: Any]]) ?? []
        let attempts = runs.flatMap { ($0["attempts"] as? [[String: Any]]) ?? [] }
        let tasks = attempts.flatMap { ($0["tasks"] as? [[String: Any]]) ?? [] }
        return try XCTUnwrap(tasks.first { $0["stationLabel"] as? String == station }, "Order \(orderReference) has no task at \(station)")
    }

    /// A time as the server writes it.
    static func time(_ value: Any?) -> Date? {
        guard let text = value as? String else { return nil }
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: text)
    }

    // The Simulated POS: an external system as far as the app is concerned.

    /// Sends a ticket, once. On a very busy machine the Simulated POS can take longer to answer than
    /// the server waits (a 503), although it has the ticket. It is then looked up, never sent again.
    func posSendTicket(ticket: String, table: String, items: [[String: Any]], more: [String: Any] = [:]) throws -> String {
        let began = Date()
        do {
            let response = try post("/dev/simpos/orders", ["ticket": ticket, "table": table, "items": items].merging(more) { $1 })
            return try XCTUnwrap((response["order"] as? [String: Any])?["id"] as? String, "The Simulated POS did not return an order")
        } catch let failure where Self.isWithoutAnswer(failure) {
            print("Checkpoint Ticket \(ticket) was sent without an answer (\(failure.localizedDescription)); looking it up")
            let deadline = Date().addingTimeInterval(60)
            repeat {
                if let id = try? posOrderId(ticket: ticket, openedSince: began.addingTimeInterval(-1)) { return id }
                Thread.sleep(forTimeInterval: 1)
            } while Date() < deadline
            throw failure
        }
    }

    private static func isWithoutAnswer(_ error: Error) -> Bool {
        if let failure = error as? HTTPFailure { return failure.status == 503 || failure.status == 0 }
        return error is URLError
    }

    /// The Simulated POS's own id of a ticket opened since a moment. An earlier test may have used the
    /// same number. The simulator and the server share the Mac's clock.
    private func posOrderId(ticket: String, openedSince: Date) throws -> String? {
        let orders = (try get("/dev/simpos/state")["orders"] as? [[String: Any]]) ?? []
        return orders.first { order in
            guard order["ticket"] as? String == ticket, let opened = Self.time(order["opened_at"]) else { return false }
            return opened >= openedSince
        }?["id"] as? String
    }

    @discardableResult
    func posAction(_ orderId: String, _ action: [String: Any]) throws -> [String: Any] {
        try post("/dev/simpos/orders/\(orderId)/actions", action)
    }

    func posEvents() throws -> [[String: Any]] {
        (try get("/dev/simpos/state")["events"] as? [[String: Any]]) ?? []
    }
}

struct Stock: Equatable, CustomStringConvertible {
    let onHand: String
    let reserved: String
    let available: String

    init(onHand: String, reserved: String, available: String) {
        self.onHand = onHand
        self.reserved = reserved
        self.available = available
    }

    init(_ onHand: String, _ reserved: String, _ available: String) {
        self.init(onHand: onHand, reserved: reserved, available: available)
    }

    /// Exact comparison: "5.000000" and "5.000" are the same quantity.
    static func == (lhs: Stock, rhs: Stock) -> Bool {
        func value(_ text: String) -> Decimal? { Decimal(string: text, locale: Locale(identifier: "en_US_POSIX")) }
        return value(lhs.onHand) == value(rhs.onHand) && value(lhs.reserved) == value(rhs.reserved) && value(lhs.available) == value(rhs.available)
    }

    var description: String { "on hand \(onHand), reserved \(reserved), available \(available)" }
}

/// Lets two test runs on two simulators take turns. Provided by `scripts/ios-test`.
enum Conductor {
    static var isAvailable: Bool { TestEnvironment.conductor != nil }

    static func signal(_ name: String) {
        guard let base = TestEnvironment.conductor else { return }
        _ = try? HTTP.send("POST", "\(base)/signal/\(name)")
    }

    static func wait(for name: String, timeout: TimeInterval = 480, file: StaticString = #filePath, line: UInt = #line) {
        guard let base = TestEnvironment.conductor else { return }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let state = try? HTTP.send("GET", "\(base)/signal/\(name)", timeout: 5) as? [String: Any], state["set"] as? Bool == true { return }
            Thread.sleep(forTimeInterval: 1)
        }
        XCTFail("Timed out waiting for the other device (\(name))", file: file, line: line)
    }

    static func stopAPI() throws { _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/api/stop", timeout: 30) }
    static func startAPI() throws { _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/api/start", timeout: 60) }

    /// Puts a location into recovery, as after a restore from a backup.
    static func beginRecovery(locationId: String) throws {
        _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/recovery/begin?location=\(locationId)", timeout: 60)
    }

    /// Makes a paired device's PIN session look unused for longer than the 15 minutes after which the
    /// server asks for a PIN again.
    static func leaveAlone(device label: String) throws {
        let name = label.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/sessions/quiet?device=\(name)", timeout: 60)
    }
}

/// Makes chosen requests of the app fail, as a bad network does. It works for an app that was launched
/// with `throughProxy`; the test's own requests go straight to the API and are never touched.
enum Faults {
    enum Kind: String {
        /// The request never reaches the server.
        case refuse
        /// The server does what was asked, and the app never hears of it.
        case lose
        /// The server does what was asked, and the app hears of it once the faults are cleared.
        case hold
    }

    /// `requests` is a pattern for "METHOD /path".
    static func set(_ kind: Kind, _ requests: String) throws {
        let pattern = try XCTUnwrap(requests.addingPercentEncoding(withAllowedCharacters: .alphanumerics))
        _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/fault/set?how=\(kind.rawValue)&match=\(pattern)")
    }

    static func clear() throws { _ = try HTTP.send("POST", "\(TestEnvironment.conductor ?? "")/fault/clear") }
}

/// What came of tapping an Undo, which the server takes for 30 seconds.
enum UndoResult {
    case undone
    /// The tap came after the 30 seconds.
    case tooLate
    /// The 30 seconds ran out during the tap, and nobody can say which was first.
    case unclear
}

class RelayUITestCase: XCTestCase {
    let app = XCUIApplication()
    var checkpoints: [String] = []

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    override func tearDown() {
        if !checkpoints.isEmpty {
            let attachment = XCTAttachment(string: checkpoints.joined(separator: "\n"))
            attachment.name = "observed-totals"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        super.tearDown()
    }

    /// The app no longer says which server it uses, so the tests ask the server itself.
    func assertDevelopmentServer(file: StaticString = #filePath, line: UInt = #line) throws {
        let meta = try XCTUnwrap(HTTP.send("GET", TestEnvironment.apiBase + "/api/v1/meta") as? [String: Any])
        let environment = try XCTUnwrap(meta["environment"] as? [String: Any])
        XCTAssertEqual(environment["name"] as? String, "development", file: file, line: line)
        XCTAssertTrue((environment["label"] as? String)?.contains("Development") == true, file: file, line: line)
        XCTAssertEqual(environment["synthetic"] as? Bool, true, file: file, line: line)
    }

    func launch(reset: Bool, extraArguments: [String] = [], throughProxy: Bool = false, timeZone: String? = nil) {
        app.launchEnvironment["RELAY_UI_TESTING"] = "1"
        app.launchEnvironment["RELAY_API_BASE_URL"] = throughProxy ? TestEnvironment.proxy ?? TestEnvironment.apiBase : TestEnvironment.apiBase
        // The zone the device is set to, as far as the app can tell.
        app.launchEnvironment["TZ"] = timeZone
        app.launchEnvironment["RELAY_UI_RESET"] = reset ? "1" : "0"
        app.launchArguments = extraArguments
        app.launch()
    }

    /// Waits for the first screen after a launch. A simulator that has just started can take
    /// minutes to bring an app up, so this waits longer than any later step.
    @discardableResult
    func waitForFirstScreen(_ identifier: String = "signin-submit", _ what: String = "the sign-in screen", timeout: TimeInterval = 180, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let target = element(identifier)
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            // The app retries the connection on its own. Tapping "Try again" here only shortened
            // the wait, and failed the test when the button left the screen first.
            if target.waitForExistence(timeout: 3) { return target }
        }
        capture("failure-\(what)")
        XCTFail("Did not see \(what) within \(Int(timeout)) s", file: file, line: line)
        return target
    }

    func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    @discardableResult
    func waitFor(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        if !element.waitForExistence(timeout: timeout) {
            capture("failure-\(what)")
            XCTFail("Did not see \(what) within \(Int(timeout)) s", file: file, line: line)
        }
        return element
    }

    func waitUntil(_ what: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line, _ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return }
            Thread.sleep(forTimeInterval: 0.5)
        }
        capture("failure-\(what)")
        XCTFail("Timed out waiting until \(what)", file: file, line: line)
    }

    func tap(_ identifier: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let target = waitFor(element(identifier), identifier, timeout: timeout, file: file, line: line)
        // A button whose work is still being sent cannot be pressed, by a person either.
        let shown = Date()
        while !target.isEnabled, Date().timeIntervalSince(shown) < 10 { Thread.sleep(forTimeInterval: 0.25) }
        press(target)
    }

    /// Taps a button twice, as a nervous finger does.
    func pressTwice(_ target: XCUIElement) {
        // A button that has just come under a finger takes no tap for a moment and is no button to the
        // system either, so asking where it can be tapped would fail.
        Thread.sleep(forTimeInterval: 1)
        _ = target.waitForExistence(timeout: 5)
        for _ in 0..<4 where !target.isHittable {
            guard dragTowards(target) else { break }
        }
        target.doubleTap()
    }

    /// Taps an Undo and asks the server what came of it. A tap that was over while the server's 30
    /// seconds still ran must have worked; anything else fails the test here. `done` is the server's
    /// time of the step being undone. The simulator and the server share the Mac's clock.
    func pressUndo(_ undo: XCUIElement, _ what: String, done: () throws -> Date?, undone: () throws -> Bool, file: StaticString = #filePath, line: UInt = #line) throws -> UndoResult {
        // A button that has just taken the place of another takes no tap for a moment.
        let shown = Date()
        while !(undo.exists && undo.isEnabled && undo.isHittable), Date().timeIntervalSince(shown) < 2 { Thread.sleep(forTimeInterval: 0.1) }
        let began = Date()
        if undo.exists { press(undo) }
        let ended = Date()
        var refusedAsLate = false
        while Date().timeIntervalSince(ended) < 30 {
            if (try? undone()) == true { return .undone }
            let alert = app.alerts.firstMatch
            if alert.exists {
                refusedAsLate = alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "30 seconds")).firstMatch.exists
                capture("undo-refused-\(what)")
                alert.buttons.firstMatch.tap()
                break
            }
            Thread.sleep(forTimeInterval: 0.5)
        }
        if try undone() { return .undone }
        let doneAt = try XCTUnwrap(try done(), "The server has no time for: \(what)", file: file, line: line)
        let from = began.timeIntervalSince(doneAt), to = ended.timeIntervalSince(doneAt)
        let times = String(format: "tapped between %.1f and %.1f s after it", from, to)
        if to < 30 {
            capture("failure-undo-\(what)")
            XCTFail("Undo did not work in time: \(what), \(times)", file: file, line: line)
        }
        let result: UndoResult = from >= 30 || refusedAsLate ? .tooLate : .unclear
        checkpoints.append("Undo not done, \(result == .tooLate ? "too late" : "unclear"): \(what), \(times)")
        return result
    }

    /// After a sign-in, iOS itself may ask to save the password, on top of whatever screen comes
    /// next. A person would answer it, so the test does. It is not part of the app.
    @discardableResult
    func answerPasswordPrompt() -> Bool {
        let later = app.buttons["Not Now"]
        guard later.exists else { return false }
        later.tap()
        checkpoints.append("iOS offered to save the password; the test chose Not Now")
        let deadline = Date().addingTimeInterval(5)
        while later.exists, Date() < deadline { Thread.sleep(forTimeInterval: 0.25) }
        return true
    }

    /// Drags by the distance needed and holds, so the element comes to rest in the upper part of
    /// the screen: clear of the keyboard, and not flung past the top bar. False when it is there.
    func dragTowards(_ target: XCUIElement) -> Bool {
        let window = app.frame
        let distance = target.frame.midY - window.height * 0.35
        guard abs(distance) > 24 else { return false }
        let step = max(-window.height * 0.3, min(window.height * 0.3, distance))
        let from = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: window.width * 0.5, dy: window.height * (step > 0 ? 0.48 : 0.2)))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -step)), withVelocity: .slow, thenHoldForDuration: 0.3)
        return true
    }

    /// The system can call a button hittable that shows through the keyboard. The tap then goes to the
    /// keyboard, and nothing happens.
    private func isBehindKeyboard(_ target: XCUIElement) -> Bool {
        let keyboard = app.keyboards.firstMatch
        // The row of suggestions stands above the frame that the system gives for the keyboard.
        return keyboard.exists && target.frame.midY > keyboard.frame.minY - 50
    }

    /// Whether the middle of the element lies on the home bar at the bottom edge, which takes the tap.
    private func isOnHomeBar(_ target: XCUIElement) -> Bool { target.frame.midY > app.frame.maxY - 20 }

    /// Whether a person would scroll before they tap it.
    private func isCovered(_ target: XCUIElement) -> Bool { isBehindKeyboard(target) || isOnHomeBar(target) }

    /// Taps an element. A tall row at a large text size can have its centre under a bar, where
    /// the system reports no tap point; it is then scrolled a little and tapped near its top.
    func press(_ target: XCUIElement) {
        if target.isHittable, !isCovered(target) { target.tap(); return }
        if answerPasswordPrompt(), target.isHittable, !isCovered(target) { target.tap(); return }
        let window = app.frame
        for _ in 0..<4 where !target.isHittable || isCovered(target) {
            guard dragTowards(target) else { break }
        }
        if target.isHittable { target.tap(); return }
        let frame = target.frame
        let y = min(max(frame.minY + 30, 110), window.height - 140)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: y)).tap()
    }

    /// Taps something that opens another screen and makes sure that screen arrived. A tap sent
    /// while the simulator is still settling can be dropped, so it is repeated once or twice.
    func tap(_ identifier: String, opening next: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let target = waitFor(element(identifier), identifier, timeout: timeout, file: file, line: line)
        let destination = element(next)
        for _ in 0..<3 {
            if destination.exists { return }
            if target.exists { press(target) }
            if destination.waitForExistence(timeout: 12) { return }
        }
        waitFor(destination, next, timeout: 5, file: file, line: line)
    }

    func type(_ text: String, into identifier: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        type(text, into: waitFor(element(identifier), identifier, timeout: timeout, file: file, line: line), named: identifier, file: file, line: line)
    }

    /// Types into the one field of a system prompt. iOS does not pass our identifiers on to a field
    /// inside an alert, so it is found by the prompt it belongs to.
    func type(_ text: String, intoAlert title: String, file: StaticString = #filePath, line: UInt = #line) {
        let field = waitFor(app.alerts[title].textFields.firstMatch, "the field in “\(title)”", timeout: 30, file: file, line: line)
        type(text, into: field, named: title, file: file, line: line)
    }

    /// Taps a field until it has the cursor. A tap that lands while the screen is still being laid
    /// out (a new text size, a sheet on its way in) does not always reach the field.
    private func focus(_ field: XCUIElement, named identifier: String, file: StaticString, line: UInt) {
        for _ in 1...4 {
            field.tap()
            let end = Date().addingTimeInterval(4)
            while Date() < end {
                if field.value(forKey: "hasKeyboardFocus") as? Bool == true {
                    Thread.sleep(forTimeInterval: 0.4)
                    return
                }
                Thread.sleep(forTimeInterval: 0.25)
            }
        }
        capture("failure-focus-\(identifier)")
        XCTFail("\(identifier) never got the cursor", file: file, line: line)
    }

    private func type(_ text: String, into field: XCUIElement, named identifier: String, file: StaticString, line: UInt) {
        // On a busy simulator a tap can land before the field takes the keyboard, and the typed
        // text then goes nowhere. Type only once the field has focus, and check it arrived.
        for attempt in 1...3 {
            focus(field, named: identifier, file: file, line: line)
            field.typeText(text)
            // Give the field a moment to report its new value before typing a second time.
            let arrived = Date().addingTimeInterval(2.5)
            while Date() < arrived {
                if hasText(field, expecting: text) { return }
                Thread.sleep(forTimeInterval: 0.25)
            }
            if attempt == 3 {
                capture("failure-typing-\(identifier)")
                XCTFail("Typing into \(identifier) did not arrive", file: file, line: line)
                return
            }
            // Part of the text arrived (a secure field shows one bullet for each character).
            // Take it out, so the next try does not add to it.
            if field.elementType == .secureTextField, let shown = field.value as? String, shown != field.placeholderValue, !shown.isEmpty {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: shown.count))
            }
        }
    }

    /// True when the field holds what was typed. A secure field reports one bullet for each
    /// character, so its length is checked; any other field must show something other than its
    /// placeholder (the system may capitalise or format what was typed).
    private func hasText(_ field: XCUIElement, expecting text: String) -> Bool {
        guard field.exists, let value = field.value as? String else { return true }
        if value.isEmpty || value == field.placeholderValue { return false }
        if field.elementType == .secureTextField { return value.count == text.count }
        return true
    }

    /// Taps the confirming button of a confirmation dialog (the last button with that title).
    func confirmDialog(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
        let matches = app.buttons.matching(NSPredicate(format: "label == %@", title))
        waitUntil("the “\(title)” confirmation appears", timeout: 15, file: file, line: line) { matches.count > 0 }
        let all = matches.allElementsBoundByIndex
        (all.last { $0.isHittable } ?? all[all.count - 1]).tap()
    }

    func goBack() {
        let back = app.navigationBars.buttons.element(boundBy: 0)
        if back.waitForExistence(timeout: 10) { back.tap() }
    }

    /// Picks an option from a menu-style picker.
    func choose(_ option: String, in identifier: String, file: StaticString = #filePath, line: UInt = #line) {
        tap(identifier, file: file, line: line)
        let item = app.buttons[option].firstMatch
        waitFor(item, "the “\(option)” option", timeout: 15, file: file, line: line)
        item.tap()
    }

    /// Turns a switch on by its control, not its label.
    func toggleOn(_ identifier: String, file: StaticString = #filePath, line: UInt = #line) {
        let toggle = app.switches[identifier].firstMatch
        scroll(to: toggle, identifier, file: file, line: line)
        if (toggle.value as? String) == "1" { return }
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        if (toggle.value as? String) != "1" { toggle.switches.firstMatch.tap() }
        XCTAssertEqual(toggle.value as? String, "1", "\(identifier) should be on", file: file, line: line)
    }

    /// A finger needs 44 by 44 points. The frame is the one the system gives for the control as it is on
    /// screen, with the button style's own padding, not a number in the source. In a list the whole row
    /// takes the tap, so there the row is what is measured.
    func expectTarget(_ identifier: String, row: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        let control = waitFor(element(identifier), identifier, file: file, line: line)
        let own = control.frame
        var frame = own
        if row {
            let cell = app.cells.containing(NSPredicate(format: "identifier == %@", identifier)).firstMatch
            if cell.exists { frame = cell.frame }
        }
        let text = String(format: "Target %@: %.1f by %.1f%@", identifier, frame.width, frame.height, row ? String(format: " (its content %.1f by %.1f)", own.width, own.height) : "")
        checkpoints.append(text)
        print("Checkpoint \(text)")
        // Half a point of rounding is not a smaller button.
        if frame.width < 43.5 || frame.height < 43.5 { XCTFail("Too small to tap. \(text)", file: file, line: line) }
    }

    func capture(_ name: String) {
        answerPasswordPrompt()
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Redeems a pairing code the way a second kitchen screen does, for when the simulator under
    /// test is the owner's own phone.
    func pairAnotherScreen(code: String) throws {
        let enrolled = try HTTP.send("POST", "\(TestEnvironment.apiBase)/api/v1/auth/devices/enroll", body: ["code": code]) as? [String: Any]
        XCTAssertNotNil(enrolled?["deviceToken"] as? String, "The pairing code shown in the app pairs a device")
    }

    func signIn(email: String = Fixtures.ownerEmail, password: String = Fixtures.password) {
        type(email, into: "signin-email")
        type(password, into: "signin-password")
        tap("signin-submit")
        awaitPasswordPrompt()
    }

    /// iOS offers to save a typed password up to some 20 seconds after it was sent, over whatever is
    /// then on screen. Answered here, it cannot come up under a later tap.
    func awaitPasswordPrompt() {
        if app.buttons["Not Now"].waitForExistence(timeout: 40) { answerPasswordPrompt() }
    }

    func pair(code: String) {
        // At a large text size the last rows of the sign-in screen are below the fold.
        enterCode(code)
    }

    /// The one box on the sign-in screen that takes any code Relay gives.
    func enterCode(_ code: String, file: StaticString = #filePath, line: UInt = #line) {
        scroll(to: element("go-code"), "I have a code", file: file, line: line)
        tap("go-code", opening: "any-code", file: file, line: line)
        type(code, into: "any-code", file: file, line: line)
        scroll(to: element("any-code-submit"), "Continue", file: file, line: line)
        tap("any-code-submit", file: file, line: line)
    }

    /// An invitation, from the sign-in screen to its own page with the code already in it.
    func openInvitation(_ code: String, file: StaticString = #filePath, line: UInt = #line) {
        enterCode(code, file: file, line: line)
        let field = waitFor(element("invite-code"), "the invitation, opened by its code", timeout: 30, file: file, line: line)
        XCTAssertEqual(field.value as? String, code, "The code is already in it", file: file, line: line)
    }

    /// Types a PIN on the screen's own keys. `into` is the row of dots, which says how many digits are
    /// in and never which. At a large text size the lower keys may have to be scrolled to.
    func enterPin(_ pin: String, into dots: String = "unlock-pin", file: StaticString = #filePath, line: UInt = #line) {
        let shown = waitFor(element(dots), "the dots of the PIN", file: file, line: line)
        for attempt in 1 ... 3 {
            for digit in pin { press(waitFor(app.buttons["pin-key-\(digit)"].firstMatch, "the key \(digit)", timeout: 10, file: file, line: line)) }
            let arrived = Date().addingTimeInterval(2.5)
            while Date() < arrived {
                if pinCount(shown) == pin.count { return }
                Thread.sleep(forTimeInterval: 0.2)
            }
            // A busy simulator can drop a tap. Start over, so that no digit is entered twice.
            if attempt < 3 { press(waitFor(app.buttons["pin-clear"].firstMatch, "Clear", timeout: 10, file: file, line: line)) }
        }
        capture("failure-pin")
        XCTFail("The PIN did not arrive: \(shown.value as? String ?? "no value")", file: file, line: line)
    }

    /// How many digits the dots say there are: the number in "4 digits entered", in any language.
    func pinCount(_ dots: XCUIElement) -> Int {
        Int((dots.value as? String ?? "").prefix { $0.isNumber }) ?? 0
    }

    /// Unlocks a paired device as one of its staff. The Unlock button is always in reach, and the PIN
    /// screen must then go away.
    func unlock(_ person: (name: String, pin: String), file: StaticString = #filePath, line: UInt = #line) {
        tap("staff-\(person.name)", timeout: 40, file: file, line: line)
        enterPin(person.pin, file: file, line: line)
        let pinField = element("unlock-pin")
        pressUnlock(file: file, line: line)
        let pressed = Date()
        var lastPress = pressed
        while Date().timeIntervalSince(pressed) < 60 {
            if !pinField.exists {
                print("Checkpoint Unlock as \(person.name): \(String(format: "%.1f", Date().timeIntervalSince(pressed))) s")
                return
            }
            // Pressed again only if the tap did not register: while the PIN is being sent it is
            // disabled, and it leaves with the screen as soon as the server's answer is in. One look
            // answers both, so a button that leaves between two looks is not a failure.
            if Date().timeIntervalSince(lastPress) > 20, (try? element("unlock-submit").snapshot())?.isEnabled == true {
                pressUnlock(file: file, line: line)
                lastPress = Date()
            }
            Thread.sleep(forTimeInterval: 0.5)
        }
        capture("failure-unlock")
        XCTFail("The PIN screen did not go away after Unlock", file: file, line: line)
    }

    /// Measures the words of an element on the screen itself: the lightest against the darkest point.
    /// The accessibility audit does not see a bar that changes its colour with what lies under it.
    func expectReadable(_ identifier: String, _ what: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let frame = waitFor(element(identifier), what, timeout: 10, file: file, line: line).frame
        let shot = app.screenshot().image
        let whole = try XCTUnwrap(shot.cgImage, file: file, line: line)
        let scale = CGFloat(whole.width) / shot.size.width
        let part = try XCTUnwrap(whole.cropping(to: CGRect(x: frame.minX * scale, y: frame.minY * scale, width: frame.width * scale, height: frame.height * scale)), file: file, line: line)
        let width = part.width, height = part.height
        var points = [UInt8](repeating: 0, count: width * height * 4)
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB), file: file, line: line)
        let drawn = points.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(part, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        XCTAssertTrue(drawn, "The picture could not be read", file: file, line: line)
        func linear(_ value: UInt8) -> Double {
            let part = Double(value) / 255
            return part <= 0.04045 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
        }
        var lightest = 0.0, darkest = 1.0
        for start in stride(from: 0, to: points.count, by: 4) {
            let light = 0.2126 * linear(points[start]) + 0.7152 * linear(points[start + 1]) + 0.0722 * linear(points[start + 2])
            lightest = max(lightest, light)
            darkest = min(darkest, light)
        }
        let contrast = (lightest + 0.05) / (darkest + 0.05)
        checkpoints.append("\(what): contrast \(String(format: "%.1f", contrast)) to 1")
        XCTAssertGreaterThan(contrast, 7, "\(what) can be read", file: file, line: line)
    }

    /// Presses the screen's one Unlock button, which must be in reach without scrolling.
    func pressUnlock(file: StaticString = #filePath, line: UInt = #line) {
        let button = waitFor(element("unlock-submit"), "the Unlock button", timeout: 10, file: file, line: line)
        XCTAssertTrue(button.isHittable, "Unlock must be in reach", file: file, line: line)
        button.tap()
    }

    /// Opens the pass's list of handed-off tickets if it is closed. It stays open afterwards. A ticket
    /// goes there once its Hand off can no longer be undone, 30 seconds after it.
    func showHandedOff(file: StaticString = #filePath, line: UInt = #line) {
        let toggle = waitFor(element("handed-off-toggle"), "the handed-off tickets control", timeout: 60, file: file, line: line)
        if toggle.label.hasPrefix("Show") {
            XCTAssertEqual(toggle.value as? String, "Collapsed", file: file, line: line)
            scroll(to: toggle, "the handed-off tickets control", file: file, line: line)
            expectTarget("handed-off-toggle", file: file, line: line)
            toggle.tap()
            waitUntil("the control says that the list is open", timeout: 10, file: file, line: line) { (toggle.value as? String) == "Expanded" }
        }
    }

    /// Identical portions share one row with one button. Opening the row shows each portion with
    /// its own button, which is how a cook acts on one of several.
    func showEachPortion(_ ticket: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "each-\(ticket)-"))
        waitFor(rows.firstMatch, "a row of ticket \(ticket) that can be opened", timeout: timeout, file: file, line: line)
        for index in 0 ..< rows.count {
            let row = rows.element(boundBy: index)
            if (row.value as? String) == "Collapsed" { press(row) }
        }
    }

    func lockDevice() {
        tap("lock-device")
        waitFor(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'staff-'")).firstMatch, "the locked screen", timeout: 30)
    }

    enum ScrollDirection { case up, down }

    /// Whether the element lies under a title bar. The rows of a list scroll through under it, and
    /// the system still calls them tappable there, but the tap goes to the bar.
    private func isUnderTitleBar(_ target: XCUIElement) -> Bool {
        let frame = target.frame
        return app.navigationBars.allElementsBoundByIndex.map(\.frame).contains { bar in
            // The status bar above it covers as much, and what is above the screen cannot be tapped at all.
            bar.minX <= frame.midX && frame.midX <= bar.maxX && frame.midY < bar.maxY && (frame.midY > bar.minY - 70 || frame.midY < 0)
        }
    }

    /// Scrolls a lazily built list until the element exists and can be tapped.
    func scroll(to target: XCUIElement, _ what: String, direction: ScrollDirection = .up, maxSwipes: Int = 8, file: StaticString = #filePath, line: UInt = #line) {
        var swipes = 0
        while !(target.exists && target.isHittable && !isUnderTitleBar(target) && !isCovered(target)), swipes < maxSwipes {
            if answerPasswordPrompt() { continue }
            swipes += 1
            // Already in the list: go to where it is, up or down. A swipe could fling past it.
            if target.exists, !target.frame.isEmpty {
                if dragTowards(target) { continue }
                break
            }
            if direction == .up { app.swipeUp() } else { app.swipeDown() }
        }
        if !target.exists {
            capture("failure-\(what)")
            XCTFail("Did not find \(what)", file: file, line: line)
        }
    }

    /// Waits for an element in a long, lazily built list: looks, scrolls down a screen, looks again.
    /// A kitchen board lists the oldest open ticket first, so a new ticket can be below the fold.
    @discardableResult
    func reveal(_ identifier: String, _ what: String, timeout: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let target = element(identifier)
        let deadline = Date().addingTimeInterval(timeout)
        var swipes = 0
        while Date() < deadline {
            if target.waitForExistence(timeout: 4) {
                // Bring it clear of the tab bar when it sits at the very bottom of the screen.
                if target.frame.midY > app.frame.height * 0.8 { app.swipeUp(velocity: .slow) }
                return target
            }
            if answerPasswordPrompt() { continue }
            if swipes < 6 {
                app.swipeUp()
            } else {
                for _ in 0..<6 { app.swipeDown() }
                swipes = -1
            }
            swipes += 1
        }
        capture("failure-\(what)")
        XCTFail("Did not see \(what) within \(Int(timeout)) s", file: file, line: line)
        return target
    }

    func openTab(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        var button = app.tabBars.buttons[name]
        if !button.waitForExistence(timeout: 8) {
            button = app.buttons[name].firstMatch
            waitFor(button, "the \(name) tab", file: file, line: line)
        }
        // A tap on the tab bar is sometimes swallowed while the screen behind it is still
        // settling. Where the bar says which tab is selected, the tab must become that one.
        let selected = NSPredicate(format: "selected == true")
        guard app.tabBars.buttons.matching(selected).count > 0 else {
            button.tap()
            return
        }
        for _ in 0..<4 {
            button.tap()
            let deadline = Date().addingTimeInterval(4)
            while Date() < deadline {
                if button.isSelected { return }
                Thread.sleep(forTimeInterval: 0.25)
            }
        }
        capture("failure-tab-\(name)")
        XCTFail("The \(name) tab did not open", file: file, line: line)
    }

    /// Reads stock from the server until it matches, then records what was observed.
    func checkpoint(_ label: String, api: OwnerAPI, beef: Stock, buns: Stock, file: StaticString = #filePath, line: UInt = #line) {
        var observedBeef = Stock("", "", "")
        var observedBuns = Stock("", "", "")
        let deadline = Date().addingTimeInterval(25)
        repeat {
            observedBeef = (try? api.stock("Ground beef")) ?? observedBeef
            observedBuns = (try? api.stock("Burger buns")) ?? observedBuns
            if observedBeef == beef, observedBuns == buns { break }
            Thread.sleep(forTimeInterval: 0.5)
        } while Date() < deadline
        let text = "Checkpoint \(label): beef \(observedBeef) | buns \(observedBuns)"
        checkpoints.append(text)
        print(text)
        XCTAssertEqual(observedBeef, beef, "Ground beef at “\(label)”", file: file, line: line)
        XCTAssertEqual(observedBuns, buns, "Burger buns at “\(label)”", file: file, line: line)
    }
}

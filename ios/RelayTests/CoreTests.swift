import Foundation
import XCTest
@testable import Relay

final class QuantityTests: XCTestCase {
    func testKilogramsAndPoundsAreOfferedTogether() {
        XCTAssertEqual(Quantity.trackingUnits, ["kg", "g", "lb", "oz", "l", "ml", "each"])
        XCTAssertEqual(Quantity.usualWeight(Locale(identifier: "es_PR")), "lb", "Stock is bought by the pound in Puerto Rico")
        XCTAssertEqual(Quantity.usualWeight(Locale(identifier: "de_DE")), "kg")
        XCTAssertEqual(Quantity.entryUnits(for: "kg", packs: ["case"]), ["kg", "case", "g", "lb", "oz"])
        XCTAssertEqual(Quantity.entryUnits(for: "lb"), ["lb", "kg", "g", "oz"])
        XCTAssertEqual(Quantity.entryUnits(for: "l"), ["l", "ml"])
        XCTAssertEqual(Quantity.entryUnits(for: "each", packs: ["box"]), ["each", "box"], "A count never becomes a weight")
        XCTAssertEqual(Quantity.entryUnits(for: ""), [], "No ingredient chosen yet")
    }

    private let us = Locale(identifier: "en_US")
    private let germany = Locale(identifier: "de_DE")

    func testWeightsKeepThreePlacesAndCountsDropZeros() {
        XCTAssertEqual(Quantity.display("4.850000", unit: "kg", locale: us), "4.850 kg")
        XCTAssertEqual(Quantity.display("5.000000", unit: "kg", locale: us), "5.000 kg")
        XCTAssertEqual(Quantity.display("9.000000", unit: "each", locale: us), "9 each")
        XCTAssertEqual(Quantity.display("0.150000", unit: "kg", locale: us), "0.150 kg")
    }

    func testDisplayFollowsLocale() {
        XCTAssertEqual(Quantity.display("4.850000", unit: "kg", locale: germany), "4,850 kg")
    }

    func testSignedChanges() {
        XCTAssertEqual(Quantity.signed("-0.150000", unit: "kg", locale: us), "−0.150 kg")
        XCTAssertEqual(Quantity.signed("1.000000", unit: "each", locale: us), "+1 each")
    }

    func testExactArithmetic() throws {
        // 5.000 − 0.150 − 0.150 − 0.150 is exactly 4.550, which binary floating point cannot promise.
        var beef = try XCTUnwrap(Quantity.decimal("5.000000"))
        let portion = try XCTUnwrap(Quantity.decimal("0.150000"))
        for _ in 0 ..< 3 { beef -= portion }
        XCTAssertEqual(beef, Quantity.decimal("4.550000"))
    }

    func testInputParsing() {
        XCTAssertEqual(Quantity.parseInput("4.8", locale: us), "4.8")
        XCTAssertEqual(Quantity.parseInput("4,8", locale: germany), "4.8")
        XCTAssertEqual(Quantity.parseInput(" 12 ", locale: us), "12")
        XCTAssertEqual(Quantity.parseInput("1,000.5", locale: us), "1000.5")
        // A comma that cannot be a thousands mark is refused: "4,8" must never become 48.
        XCTAssertNil(Quantity.parseInput("4,8", locale: us))
        XCTAssertNil(Quantity.parseInput("4,80", locale: us))
        XCTAssertNil(Quantity.parseInput("1.5", locale: germany))
        XCTAssertNil(Quantity.parseInput("1,00,000", locale: us))
        XCTAssertNil(Quantity.parseInput("4.8,000", locale: us))
        XCTAssertNil(Quantity.parseInput(",500", locale: us))
        XCTAssertEqual(Quantity.parseInput("1,234,567", locale: us), "1234567")
        XCTAssertEqual(Quantity.parseInput("1.000,5", locale: germany), "1000.5")
        XCTAssertEqual(Quantity.parseInput("4,850.0", locale: us), "4850.0")
        // What could mean two amounts is refused: a decimal comma, or a thousands mark?
        for text in ["0,150", "00,150", "0,150.5", "0,150,000", "4,850", "1,000"] { XCTAssertNil(Quantity.parseInput(text, locale: us), text) }
        for text in ["0.150", "4.850", "1.000"] { XCTAssertNil(Quantity.parseInput(text, locale: germany), text) }
        XCTAssertEqual(Quantity.parseInput("0.150", locale: us), "0.150")
        XCTAssertEqual(Quantity.parseInput("0,150", locale: germany), "0.150")
        XCTAssertNil(Quantity.parseInput("abc", locale: us))
        XCTAssertNil(Quantity.parseInput("-1", locale: us))
        XCTAssertNil(Quantity.parseInput("", locale: us))
        XCTAssertNil(Quantity.parseInput("1.2345678", locale: us))
        for text in ["2.", ".", ".5", " 12. "] { XCTAssertTrue(Quantity.isUnfinished(text, locale: us), "“\(text)” may still become a number") }
        for text in ["2.5", "12", "abc", "2.5.5", "4,8", "-1"] { XCTAssertFalse(Quantity.isUnfinished(text, locale: us), "“\(text)” is a number, or never will be") }
        XCTAssertTrue(Quantity.isUnfinished("2,", locale: germany))
    }
}

final class ServerEventParserTests: XCTestCase {
    func testParsesEventsSplitAcrossChunks() {
        var parser = ServerEventParser()
        var events = parser.feed(Array("event: stream.open\nid: 7\ndata: {\"cur".utf8))
        XCTAssertTrue(events.isEmpty)
        events = parser.feed(Array("sor\":\"a:1:7\"}\n\n".utf8))
        XCTAssertEqual(events, [ServerEvent(name: "stream.open", id: "7", data: "{\"cursor\":\"a:1:7\"}")])
    }

    func testIgnoresCommentsAndHandlesCarriageReturns() {
        var parser = ServerEventParser()
        let events = parser.feed(Array(": keep-alive\r\n\r\nevent: heartbeat\r\ndata: {}\r\n\r\n".utf8))
        XCTAssertEqual(events, [ServerEvent(name: "heartbeat", id: nil, data: "{}")])
    }

    func testJoinsMultipleDataLinesAndResetsBetweenEvents() {
        var parser = ServerEventParser()
        let events = parser.feed(Array("data: a\ndata: b\n\nevent: x\ndata: c\n\n".utf8))
        XCTAssertEqual(events, [ServerEvent(name: "message", id: nil, data: "a\nb"), ServerEvent(name: "x", id: nil, data: "c")])
    }
}

final class StreamCursorTests: XCTestCase {
    func testParsesLocationEpochAndSequence() throws {
        let cursor = try XCTUnwrap(StreamCursor("00000000-0000-4000-8000-000000000003:2:57"))
        XCTAssertEqual(cursor.locationId, "00000000-0000-4000-8000-000000000003")
        XCTAssertEqual(cursor.epoch, 2)
        XCTAssertEqual(cursor.sequence, 57)
        XCTAssertNil(StreamCursor("not-a-cursor"))
    }
}

final class JSONValueTests: XCTestCase {
    func testRoundTripsCommandPayloads() throws {
        let payload: JSONValue = ["taskId": "t1", "expectedOrderVersion": 3, "nested": ["flag": true, "none": nil], "list": [1, "two"]]
        let data = try RelayJSON.encoder.encode(payload)
        XCTAssertEqual(try RelayJSON.decoder.decode(JSONValue.self, from: data), payload)
    }

    func testDatesWithAndWithoutFractions() {
        XCTAssertNotNil(RelayJSON.parseDate("2026-01-15T17:30:00.000Z"))
        XCTAssertNotNil(RelayJSON.parseDate("2026-01-15T17:30:00Z"))
        XCTAssertNil(RelayJSON.parseDate("yesterday"))
    }
}

final class WordingTests: XCTestCase {
    func testAuditEntriesReadAsPlainWords() {
        XCTAssertEqual(Format.auditAction("inventory.count.finalized"), "Stock count finalized")
        XCTAssertEqual(Format.auditAction("order.revision.applied"), "Order updated from the POS")
        XCTAssertEqual(Format.auditAction("access.device.revoked"), "Device removed")
        XCTAssertEqual(Format.auditAction("business.handed_over"), "Restaurant handed over")
        XCTAssertEqual(Format.auditAction("access.sessions.ended"), "Signed out other devices")
        // An action this build does not know is still shown, never hidden.
        XCTAssertEqual(Format.auditAction("billing.plan.changed"), "Billing · plan · changed")
    }

    func testABlockedItemSaysWhyInWords() {
        XCTAssertEqual(Format.blockedReason("unrouted"), "No station is set for this item")
        XCTAssertEqual(Format.blockedReason("no_recipe"), Format.humanize("no_recipe"))
    }

    func testPosEventsReadAsPlainWords() {
        XCTAssertEqual(Format.posEvent("order.created"), "New order")
        XCTAssertEqual(Format.posOutcome("APPLIED"), "Applied")
        XCTAssertEqual(Format.posOutcome("DUPLICATE"), "Repeat delivery, ignored")
    }

    func testListTimesNameTheDayWhenItIsNotToday() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let now = Date(timeIntervalSince1970: 1_798_135_200) // 24 Dec 2026, 17:20 in New York
        let earlierToday = now.addingTimeInterval(-3 * 3600)
        let yesterday = now.addingTimeInterval(-26 * 3600)
        XCTAssertEqual(Format.dayAwareTime(earlierToday, timeZone: zone, now: now), Format.time(earlierToday, timeZone: zone))
        XCTAssertEqual(Format.dayAwareTime(yesterday, timeZone: zone, now: now), Format.dateTime(yesterday, timeZone: zone))
        XCTAssertNotEqual(Format.dayAwareTime(yesterday, timeZone: zone, now: now), Format.time(yesterday, timeZone: zone))
    }

    func testCutoffReadsAsAClockTime() {
        XCTAssertFalse(Format.clockTime("06:00").isEmpty)
        XCTAssertEqual(Format.clockTime("not a time"), "not a time")
    }
}

/// Older pages stay joined to a first page that keeps refreshing.
final class PagesTests: XCTestCase {
    private struct Row: Identifiable, Equatable {
        let id: Int
        /// Newer rows have higher times.
        var at: Int
        var state = "active"
    }

    /// Rows numbered by their time, newest first.
    private func rows(_ times: ClosedRange<Int>) -> [Row] { times.reversed().map { Row(id: $0, at: $0) } }
    private func join(_ first: [Row], more: Bool = true, _ older: [Row]) -> [Row] {
        Pages.join(first, more: more, older: older) { Date(timeIntervalSince1970: TimeInterval($0.at)) }
    }

    func testRowsPushedOffTheFirstPageStayInTheList() {
        // Three rows a page: 7-9, then the older 4-6 are loaded, and rows arrive two at a time.
        var older = join(rows(7 ... 9), rows(4 ... 6))
        XCTAssertEqual(older.map(\.id), [9, 8, 7, 6, 5, 4])
        for newest in [11, 13, 15] {
            older = join(rows(newest - 2 ... newest), older)
            XCTAssertEqual(older.map(\.id), Array((4 ... newest).reversed()))
        }
    }

    func testTheFirstPageSaysHowARowIsNow() {
        let joined = join([Row(id: 9, at: 9, state: "ready"), Row(id: 8, at: 8)], rows(7 ... 9))
        XCTAssertEqual(joined.map(\.state), ["ready", "active", "active"])
        XCTAssertEqual(joined.map(\.id), [9, 8, 7])
    }

    func testARowThatLeftTheListIsNotKept() {
        // 8 no longer matches the filter; 5 took a place on the page.
        XCTAssertEqual(join([Row(id: 9, at: 9), Row(id: 7, at: 7), Row(id: 6, at: 6)], rows(4 ... 9)).map(\.id), [9, 7, 6, 5, 4])
        // The first page is all there is.
        XCTAssertEqual(join(rows(8 ... 9), more: false, rows(4 ... 9)).map(\.id), [9, 8])
        XCTAssertEqual(join([], more: false, rows(4 ... 9)), [])
    }

    func testRowsOfTheSameMomentAreAllKeptOnce() {
        let first = [Row(id: 1, at: 5), Row(id: 2, at: 5)]
        XCTAssertEqual(join(first, [Row(id: 2, at: 5), Row(id: 3, at: 5), Row(id: 4, at: 4)]).map(\.id), [1, 2, 3, 4])
    }
}

/// Losing one restaurant is not losing the sign-in. The same rules as web/src/owner/model.ts.
final class ClosedLocationTests: XCTestCase {
    func testAStreamThatEndsSaysWhy() throws {
        let closed = try XCTUnwrap(APIError.streamEnded(by: "location.closed"))
        XCTAssertTrue(closed.isLocationClosed)
        XCTAssertFalse(closed.isSessionEnded || closed.isLocked, "the person stays signed in")
        XCTAssertEqual(APIError.streamEnded(by: "session.revoked")?.isSessionEnded, true)
        XCTAssertEqual(APIError.streamEnded(by: "session.locked")?.isLocked, true)
        XCTAssertNil(APIError.streamEnded(by: "kitchen.order.changed"))
        XCTAssertNil(APIError.streamEnded(by: "access.changed"))
    }

    func testAStreamThatDoesNotOpenSaysWhy() {
        XCTAssertTrue(APIError.streamRefused(status: 404).isLocationClosed)
        XCTAssertTrue(APIError.streamRefused(status: 401).isSessionEnded)
        XCTAssertTrue(APIError.streamRefused(status: 423).isLocked)
        XCTAssertFalse(APIError.streamRefused(status: 503).endsAccess, "a server in trouble is tried again")
        let missing = APIError.server(status: 404, code: "NOT_FOUND", message: "", reasons: [], retryAfterSeconds: nil)
        XCTAssertFalse(missing.endsAccess, "something else that is missing does not close the location")
    }

    func testAScreenLeftAloneAsksForAPinAndIsNotLocked() {
        let alone = APIError.server(status: 423, code: "PIN_REQUIRED", message: "", reasons: [], retryAfterSeconds: nil)
        XCTAssertTrue(alone.needsPin)
        XCTAssertFalse(alone.isLocked || alone.isSessionEnded || alone.endsAccess, "the board stays and nobody is sent to the lock screen")
        let locked = APIError.server(status: 423, code: "SESSION_LOCKED", message: "", reasons: [], retryAfterSeconds: nil)
        XCTAssertTrue(locked.isLocked && locked.endsAccess)
        XCTAssertFalse(locked.needsPin)
        // An invitation without a PIN is refused with the same code and has nothing to do with it.
        let invitation = APIError.server(status: 422, code: "PIN_REQUIRED", message: "Choose a PIN.", reasons: [], retryAfterSeconds: nil)
        XCTAssertFalse(invitation.needsPin)
        XCTAssertEqual(invitation.message, "Choose a PIN.")
        XCTAssertNil(APIError.streamEnded(by: "session.idle"), "the stream stays open")
    }

    func testWhereToGoFromALocationThatIsGone() throws {
        let session = try session([("demo", true), ("real", false), ("other", false)])
        XCTAssertEqual(session.location(opening: nil, current: "other", inDemo: false), "other", "what is still open stays")
        XCTAssertEqual(session.location(opening: "real", current: "demo", inDemo: true), "real")
        XCTAssertEqual(session.location(opening: nil, current: "gone", inDemo: false), "real", "not from a real kitchen into the demo")
        XCTAssertEqual(session.location(opening: nil, current: "gone", inDemo: true), "demo", "and not from the demo into a real kitchen")
        XCTAssertEqual(session.location(opening: nil, current: nil, inDemo: nil), "demo")
        XCTAssertEqual(try self.session([("real", false)]).location(opening: nil, current: "gone", inDemo: true), "real")
        XCTAssertNil(try self.session([]).location(opening: nil, current: "gone", inDemo: false))
    }

    func testASharedDeviceStaysWithItsLocation() throws {
        let session = try session([("one", false), ("two", false)], device: "two")
        XCTAssertEqual(session.location(opening: nil, current: "one", inDemo: false), "two")
    }

    private func session(_ places: [(id: String, demo: Bool)], device: String? = nil) throws -> SessionOverview {
        let businesses = places.map { place in
            """
            {"id":"b-\(place.id)","name":"\(place.id)","synthetic":true,"demo":\(place.demo),"role":"owner","membershipId":"m","locations":[
              {"id":"\(place.id)","name":"Main","timezone":"UTC","serviceDayCutoff":"04:00","authorityEpoch":1,"status":"active","permissions":[]}]}
            """
        }
        let paired = device.map { "{\"id\":\"d\",\"label\":\"Tablet\",\"mode\":\"station\",\"locationId\":\"\($0)\",\"stationIds\":[]}" } ?? "null"
        let json = """
        {"user":{"id":"u","displayName":"Dana"},"sessionKind":"password","expiresAt":"2026-01-15T17:30:00.000Z","device":\(paired),
         "businesses":[\(businesses.joined(separator: ","))],"environment":{"name":"local","label":"Local","synthetic":true},"idleLockSeconds":300}
        """
        return try RelayJSON.decoder.decode(SessionOverview.self, from: Data(json.utf8))
    }
}

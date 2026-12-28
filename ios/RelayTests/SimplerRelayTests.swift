import XCTest
@testable import Relay

/// First setup in four steps, made from the server's own list.
final class SetupGroupTests: XCTestCase {
    /// The recorded progress, with these server steps done and no others.
    private func setup(done: Set<String>) throws -> SetupProgress {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("setup-in-progress")) as? [String: Any])
        let steps = try XCTUnwrap(object["steps"] as? [[String: Any]])
        object["steps"] = steps.map { step in
            var step = step
            step["done"] = done.contains(step["key"] as? String ?? "")
            return step
        }
        return try RelayJSON.decoder.decode(SetupProgress.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func testTheKitchenIsReadyInFourSteps() throws {
        let progress = try setup(done: [])
        XCTAssertEqual(SetupGroup.kitchen(progress).map(\.key), [.pos, .stations, .people, .test])
        XCTAssertEqual(SetupGroup.stock(progress).map(\.key), [.recipes, .count])
    }

    func testEveryStepTheServerAsksForHasItsPlace() throws {
        let progress = try setup(done: [])
        let grouped = (SetupGroup.kitchen(progress) + SetupGroup.stock(progress)).flatMap(\.steps).map(\.key)
        // Naming the location is done by making the restaurant, before the checklist is ever seen.
        XCTAssertEqual(Set(grouped).union(["location"]), Set(progress.steps.map(\.key)))
        XCTAssertEqual(grouped.count, Set(grouped).count)
    }

    func testAStepOpensItsFirstUnfinishedPart() throws {
        let pos = try XCTUnwrap(SetupGroup.kitchen(setup(done: ["pos_connect"])).first)
        XCTAssertFalse(pos.done)
        XCTAssertEqual(pos.next?.key, "pos_map")
        XCTAssertEqual(pos.left, "Next: choose its location")
    }

    func testAStepIsDoneOnlyWithAllItsParts() throws {
        let done = try SetupGroup.kitchen(setup(done: ["pos_connect", "pos_map", "menu", "stations"]))
        XCTAssertEqual(done.map(\.done), [true, false, false, false])
        XCTAssertNil(done[0].next)
        XCTAssertNil(done[0].left)
    }
}

final class ScreenNameTests: XCTestCase {
    func testAScreenIsNamedAfterItsStation() {
        XCTAssertEqual(ScreenName.next("Grill", taken: []), "Grill")
        XCTAssertEqual(ScreenName.next("Grill", taken: ["Fry"]), "Grill")
    }

    func testASecondOneGetsANumber() {
        XCTAssertEqual(ScreenName.next("Grill", taken: ["grill"]), "Grill 2")
        XCTAssertEqual(ScreenName.next("Grill", taken: ["Grill", "Grill 2", "Grill 4"]), "Grill 3")
    }

    func testALongNameStaysWithinWhatTheServerKeeps() {
        let long = String(repeating: "Station ", count: 12)
        let first = ScreenName.next(long, taken: [])
        XCTAssertLessThanOrEqual(first.count, 60)
        let second = ScreenName.next(long, taken: [first])
        XCTAssertLessThanOrEqual(second.count, 60)
        XCTAssertNotEqual(first, second)
    }
}

final class CodeKindTests: XCTestCase {
    func testARecoveryCodeIsKnownByItsLength() {
        XCTAssertEqual(CodeKind.known("abcd-efgh jklm-npqr"), .recovery)
        XCTAssertNil(CodeKind.known("ABCD-EFGH"))
    }

    func testSixDigitsCameByEmail() {
        XCTAssertTrue(CodeKind.isEmailed("123 456"))
        XCTAssertFalse(CodeKind.isEmailed("12A 456"))
        XCTAssertFalse(CodeKind.isEmailed("1234567"))
    }

    func testAKindThisAppDoesNotKnowIsUnknown() throws {
        XCTAssertEqual(try RelayJSON.decoder.decode(CodeKindAnswer.self, from: Data(#"{"kind":"pairing"}"#.utf8)).kind, .pairing)
        XCTAssertEqual(try RelayJSON.decoder.decode(CodeKindAnswer.self, from: Data(#"{"kind":"something-new"}"#.utf8)).kind, .unknown)
    }
}

/// What Today says about stock, and how it counts the day's orders.
final class NeedsYouTests: XCTestCase {
    private func today(low: [(id: String, name: String, status: String)], runningLow: Int) throws -> Today {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("today")) as? [String: Any])
        var numbers = try XCTUnwrap(object["numbers"] as? [String: Any])
        numbers["runningLow"] = runningLow
        object["numbers"] = numbers
        object["low"] = low.map { ["ingredientId": $0.id, "name": $0.name, "baseUnit": "g", "onHand": "0", "available": "0", "lowStockThreshold": "10", "status": $0.status, "estimated": false] }
        return try RelayJSON.decoder.decode(Today.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func negative(_ ingredient: String) throws -> ExceptionList.Item {
        let json = """
        {"id":"p1","type":"NEGATIVE_STOCK","summary":"s","sourceType":"ingredient","sourceId":"\(ingredient)","status":"open","createdAt":"2026-01-15T17:30:00.000Z"}
        """
        return try RelayJSON.decoder.decode(ExceptionList.Item.self, from: Data(json.utf8))
    }

    func testFiveRowsInAllAndAProblemAlwaysHasOne() {
        XCTAssertEqual([0, 2, 3, 4, 7].map(ExceptionList.Item.rows(beside:)), [3, 3, 2, 1, 1])
    }

    func testNeedsYouCapsEveryMixAndKeepsTheFirstProblemReachable() {
        for alerts in 0...6 {
            for problems in 0...8 {
                for setup in [false, true] {
                    for stock in [false, true] {
                        let layout = NeedsYouLayout(alerts: alerts, problems: problems, setupFirst: false,
                                                    setup: setup, stock: stock, expanded: false)
                        XCTAssertLessThanOrEqual(layout.rowCount, 5)
                        XCTAssertEqual(layout.problemCount > 0, problems > 0)
                        let full = NeedsYouLayout(alerts: alerts, problems: problems, setupFirst: false,
                                                  setup: setup, stock: stock, expanded: true)
                        XCTAssertEqual(full.alertCount, alerts)
                        XCTAssertEqual(full.problemCount, problems)
                        XCTAssertEqual(full.showsDetails, problems > 0)
                        XCTAssertEqual(full.showsStock, stock)
                        XCTAssertEqual(full.showsSetup, setup)
                        XCTAssertEqual(layout.hasMore, full.rowCount > 5)
                        XCTAssertEqual(layout.totalRows, full.rowCount)
                        XCTAssertEqual(full.hasMore, layout.hasMore)
                        if !layout.hasMore { XCTAssertEqual(layout.rowCount, full.rowCount) }
                    }
                }
            }
        }
        let first = NeedsYouLayout(alerts: 5, problems: 3, setupFirst: true, setup: true, stock: true, expanded: false)
        XCTAssertTrue(first.showsSetup)
        XCTAssertEqual(first.alertCount, 3)
        XCTAssertEqual(first.problemCount, 1)
        XCTAssertEqual(first.rowCount, 5)
    }

    func testWhatHoldsATicketComesFirst() throws {
        let problems = try ["MISSING_RECIPE", "INCOMPLETE_STOCK_ESTIMATE", "UNROUTED_ITEM", "NEGATIVE_STOCK", "ORDER_INTAKE_FAILED"].map { type in
            try RelayJSON.decoder.decode(ExceptionList.Item.self, from: Data("""
            {"id":"\(type)","type":"\(type)","summary":"s","sourceType":"x","sourceId":"y","status":"open","createdAt":"2026-01-15T17:30:00.000Z"}
            """.utf8))
        }
        XCTAssertEqual(ExceptionList.Item.urgentFirst(problems).map(\.type),
                       ["UNROUTED_ITEM", "ORDER_INTAKE_FAILED", "MISSING_RECIPE", "INCOMPLETE_STOCK_ESTIMATE", "NEGATIVE_STOCK"])
    }

    func testOneIngredientIsNamed() throws {
        let need = try StockNeed.from(today(low: [("a", "Buns", "low")], runningLow: 1), problems: [])
        XCTAssertEqual(need?.text, "Running low: Buns")
        XCTAssertEqual(need?.ingredient?.ingredientId, "a")
        XCTAssertEqual(need?.belowZero, false)
    }

    func testSeveralAreCounted() throws {
        let need = try StockNeed.from(today(low: [("a", "Buns", "low"), ("b", "Beef", "negative")], runningLow: 2), problems: [])
        XCTAssertEqual(need?.text, "2 ingredients are running low")
        XCTAssertNil(need?.ingredient)
        XCTAssertEqual(need?.belowZero, true)
    }

    func testAnIngredientWithItsOwnProblemIsNotSaidTwice() throws {
        XCTAssertNil(try StockNeed.from(today(low: [("b", "Beef", "negative")], runningLow: 1), problems: [negative("b")]))
        let need = try StockNeed.from(today(low: [("a", "Buns", "low"), ("b", "Beef", "negative")], runningLow: 2), problems: [negative("b")])
        XCTAssertEqual(need?.text, "Running low: Buns")
    }

    func testEnoughStockSaysNothing() throws {
        XCTAssertNil(try StockNeed.from(today(low: [], runningLow: 0), problems: []))
    }

    func testAnOrderWithAReplacementIsOneOrder() throws {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("today")) as? [String: Any])
        var tickets = try XCTUnwrap(object["tickets"] as? [[String: Any]])
        let before = Set(tickets.compactMap { $0["orderId"] as? String }).count
        var again = tickets[0]
        again["runId"] = "00000000-0000-4000-8000-00000000ffff"
        again["replacement"] = true
        tickets.append(again)
        object["tickets"] = tickets
        let day = try RelayJSON.decoder.decode(Today.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertEqual(day.tickets.count, before + 1)
        XCTAssertEqual(day.orders, before)
    }
}

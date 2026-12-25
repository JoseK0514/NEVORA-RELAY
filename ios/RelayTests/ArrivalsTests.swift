import Foundation
import XCTest
@testable import Relay

/// Which tickets make a sound and carry the "New" mark.
final class ArrivalsTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private let grill = ["station-Grill"]

    private func order(_ reference: String, tasks: [String] = ["queued"], generation: Int? = 1, readiness: String = "waiting") throws -> BoardOrder {
        let portions: [[String: Any]] = tasks.enumerated().map { index, state in
            [
                "attemptId": "\(reference)-\(index)", "orderLineId": "line", "portionNo": index + 1, "attemptNumber": 1, "version": 1, "state": state,
                "quantity": "1", "itemName": "Burger", "variationName": NSNull(), "modifiers": [], "note": NSNull(), "coverage": "complete",
                "isRemake": false, "remakeReason": NSNull(), "hasOpenChange": false, "startedAt": NSNull(), "readyAt": NSNull(),
                "tasks": [["id": "\(reference)-\(index)-task", "stationId": "station-Grill", "stationLabel": "Grill", "state": state, "mine": true] as [String: Any]],
            ]
        }
        let run: Any = generation.map { ["id": "run-\($0)", "generation": $0, "kind": "original", "state": "active", "version": 1] as [String: Any] } ?? NSNull()
        let json: [String: Any] = [
            "id": "order-\(reference)", "displayReference": reference, "serviceType": "takeout", "version": 1, "kitchenState": "active", "commercialState": "open",
            "placedAt": "2026-01-15T17:30:00.000Z", "revisionNo": 1, "run": run, "readiness": readiness, "blockedReasons": [], "changes": [],
            "portions": portions, "heldLines": [], "blockedLines": [], "handoffs": [],
        ]
        return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testTheFirstBoardBringsNothingNewAndEachTicketAfterItComesOnce() throws {
        var arrivals = Arrivals()
        let first = try order("0041"), second = try order("0042", tasks: ["queued", "queued", "queued"])
        XCTAssertTrue(arrivals.note([first], stations: grill, at: start).isEmpty)
        XCTAssertFalse(arrivals.isNew(first, at: start))
        XCTAssertEqual(arrivals.note([first, second], stations: grill, at: start).map(\.displayReference), ["0042"], "one arrival, however many portions")
        XCTAssertTrue(arrivals.isNew(second, at: start))
        XCTAssertTrue(arrivals.note([first, second], stations: grill, at: start).isEmpty, "the same board read again")
    }

    func testAnEmptyFirstBoardStillCountsAsTheFirst() throws {
        var arrivals = Arrivals()
        XCTAssertTrue(arrivals.note([], stations: grill, at: start).isEmpty)
        XCTAssertEqual(arrivals.note([try order("0041")], stations: grill, at: start).count, 1)
    }

    func testATicketThatComesBackIsNotNew() throws {
        var arrivals = Arrivals()
        let ticket = try order("0041"), other = try order("0042")
        _ = arrivals.note([ticket], stations: grill, at: start)
        _ = arrivals.note([], stations: grill, at: start.addingTimeInterval(60))
        XCTAssertEqual(arrivals.note([ticket, other], stations: grill, at: start.addingTimeInterval(120)).map(\.displayReference), ["0042"],
                       "after a lost connection only what came meanwhile is new")
        // Handed off before this board first loaded, and taken back: known all along.
        var pass = Arrivals()
        _ = pass.note([], done: [ticket], stations: grill, at: start)
        XCTAssertTrue(pass.note([ticket], stations: grill, at: start.addingTimeInterval(5)).isEmpty)
    }

    func testMoreFoodForTheSameOrderIsNewWorkAndReleasingAHeldTicketIsNot() throws {
        var arrivals = Arrivals()
        _ = arrivals.note([], stations: grill, at: start)
        XCTAssertEqual(arrivals.note([try order("0041", tasks: [], generation: nil, readiness: "held")], stations: grill, at: start).count, 1, "the pass hears of a held ticket")
        XCTAssertTrue(arrivals.note([try order("0041")], stations: grill, at: start).isEmpty, "and not again when it is released")
        XCTAssertEqual(arrivals.note([try order("0041", generation: 2)], stations: grill, at: start).count, 1, "a replacement has to be made")
    }

    func testOnesOwnReplacementIsNewAtTheStationsAndNotAtThePassThatOpenedIt() throws {
        var pass = Arrivals(), station = Arrivals()
        let gone = try order("0041", tasks: ["ready"]), replacement = try order("0041", generation: 2)
        _ = pass.note([], done: [gone], stations: [], at: start)
        _ = station.note([], done: [gone], stations: grill, at: start)
        // The board can show it before the command has its answer.
        pass.opening(replacementFor: gone, at: start)
        XCTAssertTrue(pass.note([replacement], stations: [], at: start).isEmpty, "no sound for one's own")
        XCTAssertFalse(pass.isNew(replacement, at: start))
        XCTAssertEqual(station.note([replacement], stations: grill, at: start).count, 1)
        XCTAssertTrue(station.isNew(replacement, at: start))
        // The next one is somebody else's.
        XCTAssertEqual(pass.note([try order("0041", generation: 3)], stations: [], at: start).count, 1)
    }

    func testARefusedReplacementLeavesTheNextOneNew() throws {
        var pass = Arrivals()
        let gone = try order("0041", tasks: ["ready"])
        _ = pass.note([], done: [gone], stations: [], at: start)
        pass.opening(replacementFor: gone, at: start)
        pass.refused(replacementFor: gone)
        XCTAssertEqual(pass.note([try order("0041", generation: 2)], stations: [], at: start).count, 1, "somebody else opened it")
    }

    func testTheMarkGoesWhenSomebodyStartsAndDoesNotComeBack() throws {
        var arrivals = Arrivals()
        _ = arrivals.note([], stations: grill, at: start)
        _ = arrivals.note([try order("0041", tasks: ["queued", "queued"])], stations: grill, at: start)
        let begun = try order("0041", tasks: ["preparing", "queued"])
        XCTAssertFalse(arrivals.isNew(begun, at: start.addingTimeInterval(1)))
        _ = arrivals.note([begun], stations: grill, at: start.addingTimeInterval(1))
        let undone = try order("0041", tasks: ["queued", "queued"])
        XCTAssertTrue(arrivals.note([undone], stations: grill, at: start.addingTimeInterval(2)).isEmpty)
        XCTAssertFalse(arrivals.isNew(undone, at: start.addingTimeInterval(2)), "somebody has already seen it")
    }

    func testTheMarkGoesByItselfAfterTwoMinutes() throws {
        var arrivals = Arrivals()
        let ticket = try order("0041")
        _ = arrivals.note([], stations: grill, at: start)
        _ = arrivals.note([ticket], stations: grill, at: start)
        XCTAssertEqual(arrivals.nextEnd(after: start), start.addingTimeInterval(120))
        XCTAssertTrue(arrivals.isNew(ticket, at: start.addingTimeInterval(119)))
        XCTAssertFalse(arrivals.isNew(ticket, at: start.addingTimeInterval(120)))
        XCTAssertNil(arrivals.nextEnd(after: start.addingTimeInterval(120)))
    }

    func testSomebodyWithOtherStationsFindsTheirTicketsAlreadyThere() throws {
        var arrivals = Arrivals()
        _ = arrivals.note([try order("0041")], stations: grill, at: start)
        XCTAssertTrue(arrivals.note([try order("0042"), try order("0043")], stations: ["station-Fryer"], at: start).isEmpty)
        XCTAssertEqual(arrivals.note([try order("0042"), try order("0044")], stations: ["station-Fryer"], at: start).map(\.displayReference), ["0044"])
    }
}

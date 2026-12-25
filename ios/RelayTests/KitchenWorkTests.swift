import Foundation
import XCTest
@testable import Relay

/// How tickets are read on the kitchen screens: which portions share a row, what the totals across
/// open tickets are, and what the pass is told is still missing.
final class KitchenWorkTests: XCTestCase {
    // MARK: Building tickets

    private struct Spec {
        var item = "Burger"
        var variation: String?
        var quantity = "1"
        var modifiers: [String] = []
        var note: String?
        /// Station label → task state. A station in `mine` is one the reader works.
        var tasks: [(String, String)] = [("Grill", "queued")]
        var remake: String?
        var changed = false
    }

    private var nextId = 0

    private func uid() -> String {
        nextId += 1
        return String(format: "00000000-0000-4000-8000-%012d", nextId)
    }

    private func order(_ reference: String, _ specs: [Spec], mine: Set<String> = ["Grill"], readiness: String = "waiting") throws -> BoardOrder {
        let line = uid()
        let portions: [[String: Any]] = specs.enumerated().map { index, spec in
            let states = spec.tasks.map(\.1)
            let state = states.allSatisfy { $0 == "ready" } ? "ready" : states.contains { $0 != "queued" } ? "preparing" : "queued"
            return [
                "attemptId": uid(), "orderLineId": line, "portionNo": index + 1, "attemptNumber": 1, "version": 1, "state": state,
                "quantity": spec.quantity, "itemName": spec.item, "variationName": spec.variation as Any? ?? NSNull(),
                "modifiers": spec.modifiers.map { ["name": $0, "quantity": "1"] }, "note": spec.note as Any? ?? NSNull(),
                "coverage": "complete", "isRemake": spec.remake != nil, "remakeReason": spec.remake as Any? ?? NSNull(),
                "hasOpenChange": spec.changed, "startedAt": NSNull(), "readyAt": NSNull(),
                "tasks": spec.tasks.map { station, taskState in
                    [
                        "id": uid(), "stationId": "station-\(station)", "stationLabel": station, "state": taskState,
                        "startedAt": NSNull(), "readyAt": NSNull(), "startedBy": NSNull(), "mine": mine.contains(station),
                    ] as [String: Any]
                },
            ]
        }
        let json: [String: Any] = [
            "id": uid(), "displayReference": reference, "serviceType": "takeout", "tableRef": NSNull(), "pickupRef": "A7", "version": 1,
            "kitchenState": "active", "commercialState": "open", "placedAt": "2026-01-15T17:30:00.000Z",
            "firstReleasedAt": "2026-01-15T17:30:00.000Z", "revisionNo": 1,
            "run": ["id": uid(), "generation": 1, "kind": "original", "state": "active", "version": 1, "reason": NSNull()],
            "readiness": readiness, "blockedReasons": [], "changes": [], "portions": portions, "heldLines": [], "blockedLines": [], "handoffs": [],
        ]
        return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
    }

    // MARK: Station rows

    func testIdenticalPortionsShareOneRowAndDifferentModifiersNeverDo() throws {
        let ticket = try order("0042", [
            Spec(), Spec(), Spec(modifiers: ["No onion"]), Spec(modifiers: ["No onion"]),
        ])
        let groups = KitchenWork.stationGroups(ticket)
        XCTAssertEqual(groups.map(\.count), [2, 2])
        XCTAssertEqual(groups.map { $0.portion.modifiers.map(\.name) }, [[], ["No onion"]])
        XCTAssertEqual(groups.flatMap { $0.entries.map(\.portion.portionNo) }, [1, 2, 3, 4], "every portion is still its own action")
    }

    func testANoteAVariationOrAQuantityKeepsPortionsApart() throws {
        let ticket = try order("0042", [
            Spec(), Spec(note: "Allergy: sesame"), Spec(variation: "Large"), Spec(quantity: "0.25"), Spec(note: "  "), Spec(modifiers: ["Extra cheese", "No onion"]),
            Spec(modifiers: ["No onion", "Extra cheese"]),
        ])
        let groups = KitchenWork.stationGroups(ticket)
        // Only the plain burger and the one whose note is blank are the same food.
        XCTAssertEqual(groups.map(\.count), [2, 1, 1, 1, 1, 1])
        XCTAssertEqual(groups[1].portion.shownNote, "Allergy: sesame")
        XCTAssertNil(groups[0].entries[1].portion.shownNote)
    }

    func testStartingOneOfTwoSplitsTheRowAndFinishingBothJoinsThemAgain() throws {
        let started = try order("0042", [Spec(tasks: [("Grill", "preparing")]), Spec()])
        XCTAssertEqual(KitchenWork.stationGroups(started).map(\.state), ["preparing", "queued"])
        XCTAssertEqual(KitchenWork.stationGroups(started).map(\.count), [1, 1])

        let both = try order("0042", [Spec(tasks: [("Grill", "ready")]), Spec(tasks: [("Grill", "ready")])])
        XCTAssertEqual(KitchenWork.stationGroups(both).map(\.count), [2])
        XCTAssertEqual(KitchenWork.stationGroups(both).first?.state, "ready")
    }

    func testOnlyTheReadersOwnStationMakesARow() throws {
        let ticket = try order("0042", [Spec(tasks: [("Assembly", "queued"), ("Grill", "preparing")])])
        let groups = KitchenWork.stationGroups(ticket)
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups.first?.stationLabel, "Grill")
        XCTAssertFalse(KitchenWork.spansStations(groups))

        let both = try order("0042", [Spec(tasks: [("Assembly", "queued"), ("Grill", "preparing")])], mine: ["Grill", "Assembly"])
        XCTAssertEqual(KitchenWork.stationGroups(both).count, 2, "someone working two stations sees each station's step")
        XCTAssertTrue(KitchenWork.spansStations(KitchenWork.stationGroups(both)))
    }

    func testARemakeAndAChangedItemStandApart() throws {
        let ticket = try order("0042", [Spec(), Spec(remake: "Dropped"), Spec(changed: true)])
        XCTAssertEqual(KitchenWork.stationGroups(ticket).map(\.count), [1, 1, 1])
        XCTAssertEqual(KitchenWork.passGroups(ticket).map(\.count), [1, 1, 1])
    }

    // MARK: Totals across open tickets

    func testTotalsAddIdenticalWorkAcrossTicketsAndKeepModifiersSeparate() throws {
        let tickets = [
            try order("0042", [Spec(), Spec(), Spec(modifiers: ["No onion"])]),
            try order("0043", [Spec(), Spec(item: "Chicken sandwich")]),
            try order("0044", [Spec(modifiers: ["No onion"]), Spec(tasks: [("Grill", "preparing")])]),
        ]
        let totals = KitchenWork.totals(tickets)
        XCTAssertEqual(totals.map(\.portion.itemName), ["Burger", "Burger", "Chicken sandwich"])
        XCTAssertEqual(totals.map { $0.portion.modifiers.map(\.name) }, [[], ["No onion"], []])
        XCTAssertEqual(totals.map(\.count), [4, 2, 1], "a burger that is cooking still has to be finished, so it counts")
        XCTAssertEqual(totals.map(\.count).reduce(0, +), 7)
    }

    func testTotalsLeaveOutFinishedWorkOtherStationsAndHandedOffTickets() throws {
        let tickets = [
            try order("0042", [Spec(tasks: [("Grill", "ready")]), Spec()]),
            try order("0043", [Spec(tasks: [("Assembly", "queued")])]),
            try order("0044", [Spec()], readiness: "handed_off"),
            try order("0045", [Spec(tasks: [("Assembly", "queued"), ("Grill", "queued")])], mine: ["Grill", "Assembly"]),
        ]
        let totals = KitchenWork.totals(tickets)
        XCTAssertEqual(totals.count, 1)
        XCTAssertEqual(totals.first?.count, 2, "one unfinished on 0042, and one on 0045 counted once although it passes two of the reader's stations")
        let key = try XCTUnwrap(totals.first?.key)
        XCTAssertEqual(tickets.map { KitchenWork.contributes($0, to: key) }, [true, false, false, true])
    }

    func testNoOpenWorkMeansNoTotals() throws {
        XCTAssertTrue(KitchenWork.totals([]).isEmpty)
        XCTAssertTrue(KitchenWork.totals([try order("0042", [Spec(tasks: [("Grill", "ready")])])]).isEmpty)
    }

    // MARK: The pass

    func testThePassIsToldWhichStationStillOwesWhat() throws {
        let ticket = try order("0042", [
            Spec(tasks: [("Assembly", "preparing"), ("Grill", "ready")]),
            Spec(tasks: [("Assembly", "queued"), ("Grill", "ready")]),
            Spec(item: "Fries", tasks: [("Fryer", "queued")]),
        ], mine: [])
        let missing = KitchenWork.missing(ticket)
        XCTAssertEqual(missing.map(\.stationLabel), ["Assembly", "Fryer"], "Grill has finished, so it is not named")
        XCTAssertEqual(missing[0].items, [KitchenWork.Missing.Item(name: "Burger", count: 2)])
        XCTAssertEqual(missing[1].items, [KitchenWork.Missing.Item(name: "Fries", count: 1)])

        let ready = try order("0043", [Spec(tasks: [("Assembly", "ready"), ("Grill", "ready")])], mine: [], readiness: "ready")
        XCTAssertTrue(KitchenWork.missing(ready).isEmpty)
    }

    func testPassRowsGroupTheSamePreparationWhateverStepItIsAt() throws {
        let ticket = try order("0042", [
            Spec(tasks: [("Grill", "ready")]), Spec(tasks: [("Grill", "preparing")]), Spec(), Spec(modifiers: ["No onion"]),
        ], mine: [])
        let groups = KitchenWork.passGroups(ticket)
        XCTAssertEqual(groups.map(\.count), [3, 1])
        XCTAssertEqual(groups[0].remakeable.map(\.portionNo), [1, 2], "only food that is cooking or cooked can be remade")
    }

    func testNamesCarrySizeAndMeasuredQuantity() throws {
        let ticket = try order("0042", [Spec(variation: "Large"), Spec(item: "Brisket", quantity: "0.25")])
        XCTAssertEqual(ticket.portions.map(\.displayName), ["Burger (Large)", "Brisket · \(Quantity.display("0.25"))"])
    }

    // MARK: Recorded boards

    func testRecordedBoardsGroupWithoutLosingAPortion() throws {
        for name in ["board-station", "board-expediter", "board-owner"] {
            let board = try Fixture.decode(Board.self, name)
            for order in board.orders {
                let mine = order.portions.flatMap { portion in portion.tasks.filter(\.mine) }.count
                XCTAssertEqual(KitchenWork.stationGroups(order).map(\.count).reduce(0, +), mine, "\(name) #\(order.displayReference)")
                XCTAssertEqual(KitchenWork.passGroups(order).map(\.count).reduce(0, +), order.portions.count, "\(name) #\(order.displayReference)")
            }
        }
    }
}

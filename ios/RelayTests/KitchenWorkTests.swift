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
        /// The choices and the note the order asks for now, when the portion was started without them.
        var now: ([String], String?)?
    }

    private var nextId = 0
    /// The last ticket as the server would send it, to send it again with one thing changed.
    private var lastJSON: [String: Any] = [:]

    private func uid() -> String {
        nextId += 1
        return String(format: "00000000-0000-4000-8000-%012d", nextId)
    }

    private func order(_ reference: String, _ specs: [Spec], mine: Set<String> = ["Grill"], readiness: String = "waiting",
                       runState: String = "active", undoHandoffUntil: Date? = nil) throws -> BoardOrder {
        let line = uid()
        let portions: [[String: Any]] = specs.enumerated().map { index, spec in
            let states = spec.tasks.map(\.1)
            let state = states.allSatisfy { $0 == "ready" } ? "ready" : states.contains { $0 != "queued" } ? "preparing" : "queued"
            return [
                "attemptId": uid(), "orderLineId": line, "portionNo": index + 1, "attemptNumber": 1, "version": 1, "state": state,
                "quantity": spec.quantity, "itemName": spec.item, "variationName": spec.variation as Any? ?? NSNull(),
                "modifiers": spec.modifiers.map { ["name": $0, "quantity": "1"] }, "note": spec.note as Any? ?? NSNull(),
                "coverage": "complete", "isRemake": spec.remake != nil, "remakeReason": spec.remake as Any? ?? NSNull(),
                "hasOpenChange": spec.changed,
                "orderNow": spec.now.map { ["itemName": spec.item, "modifiers": $0.0.map { ["name": $0, "quantity": "1"] }, "note": $0.1 as Any? ?? NSNull()] as [String: Any] } as Any? ?? NSNull(),
                "startedAt": NSNull(), "readyAt": NSNull(),
                "tasks": spec.tasks.map { station, taskState in
                    [
                        "id": uid(), "stationId": "station-\(station)", "stationLabel": station, "state": taskState,
                        "startedAt": NSNull(), "readyAt": NSNull(), "startedBy": NSNull(), "mine": mine.contains(station),
                    ] as [String: Any]
                },
            ]
        }
        let until: Any = undoHandoffUntil.map { ISO8601DateFormatter().string(from: $0) } ?? NSNull()
        let json: [String: Any] = [
            "id": uid(), "displayReference": reference, "serviceType": "takeout", "tableRef": NSNull(), "pickupRef": "A7", "version": 1,
            "kitchenState": "active", "commercialState": "open", "placedAt": "2026-01-15T17:30:00.000Z",
            "firstReleasedAt": "2026-01-15T17:30:00.000Z", "revisionNo": 1,
            "run": ["id": uid(), "generation": 1, "kind": "original", "state": runState, "version": 1, "reason": NSNull(), "undoHandoffUntil": until],
            "readiness": readiness, "blockedReasons": [], "changes": [], "portions": portions, "heldLines": [], "blockedLines": [], "handoffs": [],
        ]
        lastJSON = json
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

    func testARowStaysTogetherWhileOneTapIsSentForAllOfIt() throws {
        let tapped = try order("0042", [Spec(), Spec()])
        let tasks = Dictionary(uniqueKeysWithValues: tapped.portions.flatMap(\.tasks).map { ($0.id, $0) })
        // The server has started the first of the two, and the board was read again before the second.
        var halfway = tapped
        let other = try order("0042", [Spec(tasks: [("Grill", "preparing")]), Spec()])
        halfway.portions[0].tasks = [started(tapped.portions[0].tasks[0], like: other.portions[0].tasks[0])]
        XCTAssertEqual(KitchenWork.stationGroups(halfway).map(\.count), [1, 1], "as the server has it, the row is split")

        let shown = KitchenWork.asItStood(halfway, for: tasks)
        XCTAssertEqual(KitchenWork.stationGroups(shown).map(\.count), [2])
        XCTAssertEqual(KitchenWork.stationGroups(shown).map(\.state), ["queued"])
        XCTAssertEqual(KitchenWork.stationLayout(shown), KitchenWork.stationLayout(tapped), "no button moves")
        XCTAssertEqual(KitchenWork.asItStood(halfway, for: [:]), halfway, "with nothing being sent it is the server's ticket")
    }

    /// The same task, at the step of another.
    private func started(_ task: Portion.Task, like other: Portion.Task) -> Portion.Task {
        Portion.Task(id: task.id, stationId: task.stationId, stationLabel: task.stationLabel, state: other.state, startedAt: other.startedAt,
                     readyAt: other.readyAt, startedBy: other.startedBy, mine: task.mine, undoStartUntil: nil, undoReadyUntil: nil)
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

    // MARK: Undo for Start and the target time

    private func entry(_ source: KitchenWork.Entry, state: String? = nil, undoUntil: Date?, undoReadyUntil: Date? = nil) -> KitchenWork.Entry {
        let task = source.task
        return KitchenWork.Entry(portion: source.portion, task: Portion.Task(
            id: task.id, stationId: task.stationId, stationLabel: task.stationLabel, state: state ?? task.state,
            startedAt: task.startedAt, readyAt: task.readyAt, startedBy: task.startedBy, mine: task.mine, undoStartUntil: undoUntil,
            undoReadyUntil: undoReadyUntil))
    }

    func testAStartCanBeTakenBackOnlyUntilTheServersDeadline() throws {
        let started = try order("0042", [Spec(tasks: [("Grill", "preparing")]), Spec(tasks: [("Grill", "preparing")]), Spec(tasks: [("Grill", "preparing")])])
        let rows = KitchenWork.stationGroups(started)
        XCTAssertEqual(rows.map(\.count), [3])
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let entries = [
            entry(rows[0].entries[0], undoUntil: now.addingTimeInterval(12)),
            entry(rows[0].entries[1], undoUntil: nil),
            entry(rows[0].entries[2], undoUntil: now.addingTimeInterval(-1)),
        ]
        XCTAssertEqual(KitchenWork.undoable(entries, serverNow: now).map(\.task.id), [entries[0].task.id], "only the one the server still offers")
        XCTAssertEqual(KitchenWork.undoable(entries, serverNow: now.addingTimeInterval(12)).count, 0, "nothing once the deadline arrives")
        // A device whose clock runs a minute fast still reads the server's deadline correctly
        // once the difference is taken off.
        let deviceNow = now.addingTimeInterval(60)
        XCTAssertEqual(KitchenWork.undoable(entries, serverNow: deviceNow.addingTimeInterval(-60)).count, 1)
        // A task no longer being prepared is never offered, whatever deadline it carries.
        let ready = entry(rows[0].entries[0], state: "ready", undoUntil: now.addingTimeInterval(12))
        XCTAssertEqual(KitchenWork.undoable([ready], serverNow: now).count, 0)
    }

    func testAWholeReadyRowCanBeTakenBackPortionByPortionWhileTheServerOffersIt() throws {
        let made = try order("0042", [Spec(tasks: [("Grill", "ready")]), Spec(tasks: [("Grill", "ready")]), Spec(tasks: [("Grill", "ready")])])
        let row = try XCTUnwrap(KitchenWork.stationGroups(made).first)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let entries = [
            entry(row.entries[0], undoUntil: nil, undoReadyUntil: now.addingTimeInterval(20)),
            entry(row.entries[1], undoUntil: nil, undoReadyUntil: now.addingTimeInterval(20)),
            entry(row.entries[2], undoUntil: nil),
        ]
        XCTAssertEqual(KitchenWork.recallable(entries, serverNow: now).map(\.id), [entries[0].id, entries[1].id], "one made earlier, or by somebody else, stays ready")
        XCTAssertTrue(KitchenWork.recallable(entries, serverNow: now.addingTimeInterval(20)).isEmpty)
        let cooking = entry(row.entries[0], state: "preparing", undoUntil: nil, undoReadyUntil: now.addingTimeInterval(20))
        XCTAssertTrue(KitchenWork.recallable([cooking], serverNow: now).isEmpty)
    }

    func testATicketJustHandedOffStaysInItsPlaceWhileThatCanBeUndone() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func handedOff(_ reference: String, until: Date?) throws -> BoardOrder {
            try order(reference, [Spec(tasks: [("Grill", "ready")])], readiness: "handed_off", runState: "handed_off", undoHandoffUntil: until)
        }
        let board = [
            try order("0041", [Spec()]),
            try handedOff("0042", until: nil),
            try order("0043", [Spec(tasks: [("Grill", "ready")])], readiness: "ready"),
            try handedOff("0044", until: now.addingTimeInterval(12)),
            try order("0045", [Spec(tasks: [("Grill", "ready")])], readiness: "ready"),
        ]
        let during = KitchenWork.passTickets(board, serverNow: now)
        XCTAssertEqual(during.open.map(\.displayReference), ["0043", "0044", "0045", "0041"], "among the ones that are ready, as before it was handed off")
        XCTAssertEqual(during.done.map(\.displayReference), ["0042"])
        let after = KitchenWork.passTickets(board, serverNow: now.addingTimeInterval(12))
        XCTAssertEqual(after.open.map(\.displayReference), ["0043", "0045", "0041"])
        XCTAssertEqual(after.done.map(\.displayReference), ["0042", "0044"])
        XCTAssertFalse(KitchenWork.canUndoHandoff(board[2], serverNow: now), "nothing to undo on a ticket that is still here")
    }

    func testATicketAManagerClosedWasHandedOffByNobody() throws {
        func closed(_ generation: Int, byManager: Any?) throws -> BoardOrder {
            _ = try order("0046", [Spec(tasks: [("Grill", "ready")])], readiness: "handed_off", runState: "handed_off")
            var json = lastJSON
            var entry: [String: Any] = ["generation": generation, "kind": "original", "committedAt": "2026-01-15T18:30:00.000Z", "by": "Dana Owner"]
            if let byManager { entry["closedByManager"] = byManager }
            json["handoffs"] = [entry]
            return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
        }
        XCTAssertTrue(KitchenWork.isClosedByManager(try closed(1, byManager: true)))
        XCTAssertFalse(KitchenWork.isClosedByManager(try closed(1, byManager: false)))
        XCTAssertFalse(KitchenWork.isClosedByManager(try closed(1, byManager: nil)), "a server that does not say so yet")
        XCTAssertFalse(KitchenWork.isClosedByManager(try closed(2, byManager: true)), "another part of the order was closed, not this one")
    }

    // MARK: After the PIN

    func testATapIsCarriedOutAfterThePinOnlyOnATicketThatIsStillAsItWas() throws {
        let saw = try order("0042", [Spec(), Spec()])
        XCTAssertTrue(KitchenWork.isAsItWas(now: saw, saw: saw))
        XCTAssertFalse(KitchenWork.isAsItWas(now: nil, saw: saw), "it left the board")
        let sent = lastJSON
        XCTAssertFalse(KitchenWork.isAsItWas(now: try order("0042", [Spec(), Spec()]), saw: saw), "another order with the same number")
        func changed(_ change: (inout [String: Any]) -> Void) throws -> BoardOrder {
            var json = sent
            change(&json)
            return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
        }
        XCTAssertTrue(KitchenWork.isAsItWas(now: try changed { _ in }, saw: saw), "read again, and the same")
        XCTAssertFalse(KitchenWork.isAsItWas(now: try changed { $0["version"] = 2 }, saw: saw))
        XCTAssertFalse(KitchenWork.isAsItWas(now: try changed { $0["readiness"] = "ready" }, saw: saw))
        XCTAssertFalse(KitchenWork.isAsItWas(now: try changed { json in
            var portions = json["portions"] as? [[String: Any]] ?? []
            var tasks = portions[0]["tasks"] as? [[String: Any]] ?? []
            tasks[0]["mine"] = false
            portions[0]["tasks"] = tasks
            json["portions"] = portions
        }, saw: saw), "somebody with other stations entered their PIN")
    }

    // MARK: Which station a row at the pass waits for

    func testARowAtThePassSaysWhichStationsItWaitsFor() throws {
        let ticket = try order("0042", [
            Spec(tasks: [("Grill", "ready"), ("Assembly", "preparing")]), Spec(tasks: [("Grill", "queued"), ("Assembly", "queued")]),
            Spec(item: "Fries", tasks: [("Fryer", "ready")]),
        ])
        let rows = KitchenWork.passGroups(ticket)
        XCTAssertEqual(KitchenWork.owing(rows[0]), [KitchenWork.Owing(stationLabel: "Assembly", count: 2), KitchenWork.Owing(stationLabel: "Grill", count: 1)])
        XCTAssertFalse(KitchenWork.isMade(rows[0]))
        XCTAssertTrue(KitchenWork.owing(rows[1]).isEmpty)
        XCTAssertTrue(KitchenWork.isMade(rows[1]))
        XCTAssertFalse(KitchenWork.isMade(try XCTUnwrap(KitchenWork.passGroups(try order("0043", [Spec(tasks: [])])).first)), "an item no station makes is not made")
    }

    func testATicketIsLateAtTheTargetTimeAndVeryLateAtTwiceIt() {
        XCTAssertEqual(KitchenWork.wait(minutes: 9, target: 10), .onTime)
        XCTAssertEqual(KitchenWork.wait(minutes: 10, target: 10), .late)
        XCTAssertEqual(KitchenWork.wait(minutes: 19, target: 10), .late)
        XCTAssertEqual(KitchenWork.wait(minutes: 20, target: 10), .veryLate)
        XCTAssertEqual(KitchenWork.wait(minutes: 6, target: 6), .late, "the owner's own target, not a fixed ten minutes")
        XCTAssertEqual(KitchenWork.wait(minutes: 12, target: 6), .veryLate)
        XCTAssertEqual(KitchenWork.wait(minutes: 0, target: 0), .onTime, "a nonsense target never makes a new ticket late")
    }

    func testTheLayoutOfATicketChangesWithAStepAndNotWithEveryReading() throws {
        let ticket = try order("0042", [Spec(), Spec()])
        let read = lastJSON
        func again(_ state: String) throws -> BoardOrder {
            var json = read
            json["version"] = 2
            var portions = json["portions"] as? [[String: Any]] ?? []
            var tasks = portions[0]["tasks"] as? [[String: Any]] ?? []
            tasks[0]["state"] = state
            portions[0]["tasks"] = tasks
            portions[0]["state"] = state
            json["portions"] = portions
            return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let before = KitchenWork.stationLayout(ticket)
        XCTAssertEqual(before.steps.count, 2)
        XCTAssertEqual(before.rows, 1)
        XCTAssertEqual(KitchenWork.stationLayout(try again("queued")), before)
        XCTAssertNotEqual(KitchenWork.stationLayout(try again("preparing")), before)
    }

    func testTheWaitFollowsTheServersClockWhateverTheDeviceSays() {
        let released = Date(timeIntervalSince1970: 1_800_000_000), server = released.addingTimeInterval(9 * 60 + 59)
        for ahead: TimeInterval in [-2700, 0, 2700] {
            let device = server.addingTimeInterval(-ahead)
            XCTAssertEqual(KitchenWork.minutesWaited(since: released, deviceNow: device, offset: ahead), 9)
            XCTAssertEqual(KitchenWork.minutesWaited(since: released, deviceNow: device.addingTimeInterval(1), offset: ahead), 10)
        }
        XCTAssertEqual(KitchenWork.minutesWaited(since: released, deviceNow: released.addingTimeInterval(-90), offset: 0), 0, "never below zero")
    }

    func testRecordedBoardsCarryTheTargetTimeAndTheUndoOffer() throws {
        let station = try Fixture.decode(Board.self, "board-station")
        XCTAssertEqual(station.targetTicketMinutes, 10)
        let tasks = station.orders.flatMap(\.portions).flatMap(\.tasks)
        XCTAssertTrue(tasks.contains { $0.undoStartUntil != nil }, "the cook who just tapped Start is offered the undo")
        XCTAssertTrue(tasks.filter { !$0.mine }.allSatisfy { $0.undoStartUntil == nil }, "never for another station's task")
        let pass = try Fixture.decode(Board.self, "board-expediter")
        XCTAssertTrue(pass.orders.flatMap(\.portions).flatMap(\.tasks).allSatisfy { $0.undoStartUntil == nil }, "the pass did not start anything")
    }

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

    // MARK: Where tickets stand

    private func standing(_ places: [KitchenWork.Place]) -> [String] {
        places.map { $0.gone ? "(\($0.order.displayReference))" : $0.order.displayReference }
    }

    func testATicketThatLeavesKeepsItsPlaceUntilACalmMoment() throws {
        let a = try order("A", [Spec()]), b = try order("B", [Spec()]), c = try order("C", [Spec()])
        let before = KitchenWork.settled([a, b])
        let held = KitchenWork.places(before: before, now: [b, c])
        XCTAssertEqual(standing(held), ["(A)", "B", "C"])
        XCTAssertEqual(KitchenWork.places(before: held, now: [b, c]), held, "Working it out again changes nothing")
        XCTAssertEqual(standing(KitchenWork.places(before: held, now: [a, b, c])), ["A", "B", "C"], "A ticket that comes back takes its own place")
        XCTAssertEqual(standing(KitchenWork.settled([b, c])), ["B", "C"])
    }

    func testANewOrMovedTicketMovesNoOther() throws {
        let a = try order("A", [Spec()]), b = try order("B", [Spec()]), n = try order("N", [Spec()])
        XCTAssertEqual(standing(KitchenWork.places(before: KitchenWork.settled([a, b]), now: [n, b, a])), ["A", "B", "N"])
    }

    func testAnEmptyBoardHoldsNothing() throws {
        let a = try order("A", [Spec()]), b = try order("B", [Spec()])
        XCTAssertEqual(standing(KitchenWork.places(before: [], now: [a, b])), ["A", "B"])
        let last = KitchenWork.places(before: KitchenWork.settled([a]), now: [])
        XCTAssertEqual(standing(last), ["(A)"])
        XCTAssertEqual(KitchenWork.places(before: last, now: []), last)
        XCTAssertEqual(standing(KitchenWork.places(before: last, now: [b])), ["B"], "Nothing is left standing, so nothing has to hold still")
    }

    // MARK: Runs

    func testOnlyAReplacementIsCalledOneAndReplacementsAreCounted() {
        func trip(_ generation: Int, _ kind: String?) -> KitchenWork.Trip { KitchenWork.Trip(generation: generation, kind: kind) }
        let trips = [trip(1, "original"), trip(2, "original"), trip(3, "replacement"), trip(4, "original"), trip(5, "replacement")]
        XCTAssertEqual(trips.map { KitchenWork.tripName($0, among: trips) }, [nil, "Later items", "Replacement", "Later items", "Replacement 2"])
        // Where the others are not known, it is not numbered.
        XCTAssertEqual(KitchenWork.tripName(trip(5, "replacement"), among: []), "Replacement")
        // An older server sends no kind: every run after the first was a replacement.
        let old = [trip(1, nil), trip(2, nil), trip(3, nil)]
        XCTAssertEqual(old.map { KitchenWork.tripName($0, among: old) }, [nil, "Replacement", "Replacement 2"])
    }

    // MARK: What changed after the start

    func testAStartedPortionSaysWhatTheOrderAsksForNow() throws {
        let ticket = try order("0042", [Spec(modifiers: ["Well done"], note: "No onions", tasks: [("Grill", "preparing")], changed: true, now: (["Gluten-free bun"], "PEANUT ALLERGY"))])
        let news = try XCTUnwrap(ticket.portions[0].news)
        XCTAssertEqual([news.wanted.map(\.name), news.dropped.map(\.name)], [["Gluten-free bun"], ["Well done"]])
        XCTAssertEqual([news.item, news.note, news.droppedNote], [nil, "PEANUT ALLERGY", "No onions"])
        XCTAssertEqual(KitchenWork.lateWarnings(ticket.portions[0]), ["PEANUT ALLERGY"])
        XCTAssertTrue(KitchenWork.warns(ticket.portions[0]))
    }

    func testWhatIsAsTheOrderAsksForSaysNothing() throws {
        let ticket = try order("0042", [Spec(), Spec(note: "No onions", now: ([], " No onions ")), Spec(note: "PEANUT ALLERGY")])
        XCTAssertEqual(ticket.portions.map(\.news), [nil, nil, nil])
        XCTAssertEqual(ticket.portions.map(KitchenWork.warns), [false, false, true])
    }

    /// Two burgers on the grill, and an allergy that came for one of them: never one row of two.
    func testAPortionMadeBeforeAnAllergyIsNeverInTheRowOfOneThatIsAsAskedFor() throws {
        let cooking = [("Grill", "preparing")]
        let ticket = try order("0042", [Spec(tasks: cooking), Spec(tasks: cooking, now: ([], "PEANUT ALLERGY"))], mine: ["Grill"])
        XCTAssertEqual(KitchenWork.stationGroups(ticket).map(\.count), [1, 1])
        XCTAssertEqual(KitchenWork.passGroups(ticket).map(\.count), [1, 1])
        XCTAssertEqual(KitchenWork.totals([ticket]).map { KitchenWork.warns($0.portion) }.filter { $0 }.count, 1)
    }

    func testAReplacementListsEachLineAsTheOrderAsksForItNow() throws {
        let done = [("Grill", "ready")]
        let served = try order("0042", [Spec(tasks: done), Spec(tasks: done)], readiness: "handed_off", runState: "handed_off")
        XCTAssertEqual(KitchenWork.replacementLines(served).map { [$0.name, "\($0.most)", $0.note ?? "-"] }, [["Burger", "2", "-"]])

        let late = try order("0043", [Spec(tasks: done, now: (["Gluten-free bun"], "PEANUT ALLERGY"))], readiness: "blocked", runState: "handed_off")
        func line(_ id: String, _ name: String, _ change: String, _ quantity: String) -> BoardOrder.Change.Line {
            BoardOrder.Change.Line(orderLineId: id, itemName: name, change: change, quantity: quantity, leftKitchen: "1", modifiers: [], note: nil)
        }
        var news = change(late, portion: nil, allowed: ["dismiss", "open_replacement_run"])
        news.lines = [line(late.portions[0].orderLineId, "Burger", "more", "3"), line("soda", "Soda", "added", "1"), line("soup", "Soup", "removed", "0"), line("steak", "Steak", "added", "0.25")]
        let lines = KitchenWork.replacementLines(ticket(late, changes: [news]))
        XCTAssertEqual(lines.map(\.name), ["Burger", "Soda", "Steak"], "what was canceled is not made again")
        XCTAssertEqual(lines.map(\.most), [3, 1, 1])
        XCTAssertEqual([lines[0].modifiers.map(\.name), [lines[0].note ?? "-"]], [["Gluten-free bun"], ["PEANUT ALLERGY"]])
    }

    /// Another line changed while the sheet was open: it is read again before anything is sent.
    func testALateChangeThatSaysMoreIsNotTheOneThatWasRead() throws {
        let base = try order("0042", [Spec()], readiness: "blocked", runState: "handed_off")
        var first = change(base, portion: nil, allowed: ["dismiss", "open_replacement_run"])
        first.lines = []
        var second = first
        second.lines = [BoardOrder.Change.Line(orderLineId: "soda", itemName: "Soda", change: "added", quantity: "1", leftKitchen: "0", modifiers: [], note: nil)]
        XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 2, changes: [second]), saw: ticket(base, changes: [first]), change: first, decision: "dismiss"), .changed(second))
    }

    // MARK: What a sheet may still send

    /// The same ticket at another version, with these changes, portions left out, or another run.
    private func ticket(_ order: BoardOrder, version: Int = 1, changes: [BoardOrder.Change] = [], dropping: Int = 0, run: String? = nil) -> BoardOrder {
        BoardOrder(
            id: order.id, displayReference: order.displayReference, serviceType: order.serviceType, tableRef: order.tableRef, pickupRef: order.pickupRef,
            version: version, kitchenState: order.kitchenState, commercialState: order.commercialState, placedAt: order.placedAt,
            firstReleasedAt: order.firstReleasedAt, revisionNo: order.revisionNo,
            run: order.run.map { BoardOrder.Run(id: run ?? $0.id, generation: $0.generation, kind: $0.kind, state: $0.state, version: $0.version, reason: $0.reason, undoHandoffUntil: nil) },
            readiness: order.readiness, recoveryRequired: order.recoveryRequired, blockedReasons: order.blockedReasons, changes: changes,
            portions: Array(order.portions.dropFirst(dropping)), heldLines: order.heldLines, blockedLines: order.blockedLines, handoffs: order.handoffs
        )
    }

    /// An open change to one portion of a ticket.
    private func change(_ order: BoardOrder, portion: Int? = 0, id: String? = nil, now modifier: String = "No onion", allowed: [String] = ["retain", "cancel", "replace"]) -> BoardOrder.Change {
        BoardOrder.Change(
            id: id ?? uid(), kind: portion == nil ? "late_change_after_handoff" : "modifier_changed", summary: "Burger changed", itemName: "Burger",
            newModifiers: [Portion.Modifier(name: modifier, quantity: "1")], newNote: nil, attemptId: portion.map { order.portions[$0].attemptId },
            orderLineId: portion.map { order.portions[$0].orderLineId }, sourceRevisionNo: 2, createdAt: order.placedAt, allowedDecisions: allowed
        )
    }

    func testADecisionCarriesTheVersionOnTheBoardNowNotTheOneItsSheetOpenedWith() throws {
        let base = try order("0042", [Spec(), Spec()])
        let open = change(base)
        let saw = ticket(base, changes: [open])
        XCTAssertEqual(KitchenWork.decisionCheck(now: saw, saw: saw, change: open, decision: "retain"), .send(version: 1, changeId: open.id))
        XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 5, changes: [open]), saw: saw, change: open, decision: "retain"), .send(version: 5, changeId: open.id))
        // An update to another item makes the server list this change again, under a new id.
        let again = change(base)
        XCTAssertNotEqual(again.id, open.id)
        XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 6, changes: [change(base, portion: 1), again]), saw: saw, change: open, decision: "retain"),
                       .send(version: 6, changeId: again.id))
    }

    func testADecisionIsNotSentAboutAChangeThePersonHasNotRead() throws {
        let base = try order("0042", [Spec(), Spec()])
        let open = change(base)
        let saw = ticket(base, changes: [open])
        // The POS changed the item again: the first change was replaced by another.
        let next = change(base, now: "Extra cheese")
        XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 2, changes: [next]), saw: saw, change: open, decision: "retain"), .changed(next))
        // The same change, saying something else now.
        let reworded = change(base, id: open.id, now: "Extra cheese")
        XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 2, changes: [reworded]), saw: saw, change: open, decision: "retain"), .changed(reworded))
        // A newer change that does not allow this decision, a change to another portion, no change, and no ticket.
        for changes in [[change(base, allowed: ["dismiss"])], [change(base, portion: 1)], []] {
            XCTAssertEqual(KitchenWork.decisionCheck(now: ticket(base, version: 2, changes: changes), saw: saw, change: open, decision: "retain"), .closed)
        }
        XCTAssertEqual(KitchenWork.decisionCheck(now: nil, saw: saw, change: open, decision: "retain"), .closed)
    }

    func testADecisionAboutAPortionThatWasRemadeMeanwhileIsNotSentUntilThatWasSaid() throws {
        let base = try order("0042", [Spec(), Spec()])
        let open = change(base)
        let saw = ticket(base, changes: [open])
        let now = ticket(base, version: 3, changes: [open], dropping: 1)
        XCTAssertEqual(KitchenWork.decisionCheck(now: now, saw: saw, change: open, decision: "retain"), .remade)
        // Once seen, the change is still open and still has to be decided.
        XCTAssertEqual(KitchenWork.decisionCheck(now: now, saw: now, change: open, decision: "retain"), .send(version: 3, changeId: open.id))
        // The server may move the change along to the portion that is made instead.
        let moved = ticket(base, version: 3, changes: [change(base, portion: 1, id: open.id)], dropping: 1)
        XCTAssertEqual(KitchenWork.decisionCheck(now: moved, saw: saw, change: open, decision: "retain"), .remade)
        XCTAssertEqual(KitchenWork.decisionCheck(now: moved, saw: moved, change: open, decision: "retain"), .send(version: 3, changeId: open.id))
    }

    func testAReplacementCarriesTheVersionOnTheBoardNowAndWaitsWhenTheTicketMovedOnUnseen() throws {
        let saw = try order("0044", [Spec()], readiness: "handed_off")
        XCTAssertEqual(KitchenWork.replacementCheck(now: ticket(saw, version: 7), saw: saw), .send(version: 7))
        XCTAssertEqual(KitchenWork.replacementCheck(now: nil, saw: saw), .send(version: 1), "a ticket off the board is for the server to judge")
        let late = change(saw, portion: nil, allowed: ["dismiss"])
        let now = ticket(saw, version: 2, changes: [late])
        XCTAssertEqual(KitchenWork.replacementCheck(now: now, saw: saw), .changed([late]))
        XCTAssertEqual(KitchenWork.replacementCheck(now: now, saw: now), .send(version: 2))
        XCTAssertEqual(KitchenWork.replacementCheck(now: ticket(saw, version: 2, run: uid()), saw: saw), .reopened)
    }
}

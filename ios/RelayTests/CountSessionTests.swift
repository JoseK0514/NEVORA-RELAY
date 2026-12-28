import XCTest

@testable import Relay

/// One count while the kitchen keeps working. The server's own arithmetic is tested in
/// `backend/test/domain/count-while-cooking.test.ts`; this is what the app asks, sends and says.
@MainActor
final class CountSessionTests: XCTestCase {
    /// Stands in for the server: a stock history, one open count, and the commands it was sent.
    @MainActor
    final class Shelf {
        struct Entry {
            let sequence: Int
            let kind: String
            let quantity: Decimal
            var corrects: String?
        }

        var entries: [Entry] = [Entry(sequence: 1, kind: "opening", quantity: 5)]
        var counts: [(id: String, status: String, cutoff: Int, expected: Decimal, observed: Decimal?)] = []
        var sent: [String] = []
        /// Runs before the next command of this name is carried out.
        var before: [String: () throws -> Void] = [:]
        /// Runs after a command was carried out: its answer is lost when this throws.
        var after: [String: () throws -> Void] = [:]
        var pageSize = 200
        private var sequence = 1

        var onHand: Decimal { entries.map(\.quantity).reduce(0, +) }

        func move(_ kind: String, _ quantity: String, corrects: String? = nil) {
            sequence += 1
            entries.append(Entry(sequence: sequence, kind: kind, quantity: Decimal(string: quantity)!, corrects: corrects))
        }

        var server: CountSession.Server {
            CountSession.Server(send: { command, payload in try self.carryOut(command, payload) }, read: { try self.page(before: $0) })
        }

        func start(finalizes: Bool = true, dropping old: String? = nil) async throws -> CountSession {
            try await CountSession.start(ingredientId: "beef", finalizes: finalizes, dropping: old, server: server)
        }

        private func carryOut(_ command: String, _ payload: JSONValue) throws -> CommandReceipt {
            try before.removeValue(forKey: command)?()
            sent.append(command)
            var result: [String: Any] = [:]
            switch command {
            case "inventory.openCount":
                guard !counts.contains(where: { $0.status == "open" }) else { throw Self.refused("COUNT_ALREADY_OPEN") }
                sequence += 1
                counts.insert(("count-\(counts.count + 1)", "open", sequence, onHand, nil), at: 0)
                result = ["countId": counts[0].id, "cutoffSequence": sequence]
            case "inventory.voidCount":
                counts[try openCount(payload)].status = "void"
            case "inventory.recordCount":
                XCTAssertEqual(payload["timing"]?.stringValue, "confirmed")
                let amount = try XCTUnwrap(payload["observedQuantity"]?.stringValue)
                counts[try openCount(payload)].observed = Decimal(string: amount)
                result = ["observedQuantity": amount]
            case "inventory.finalizeCount":
                let index = try openCount(payload)
                let count = counts[index]
                if entries.contains(where: { $0.sequence > count.cutoff && $0.kind == "correction" }) {
                    counts[index].status = "needs_recount"
                    result = ["status": "needs_recount"]
                } else {
                    let adjustment = count.observed! - count.expected
                    counts[index].status = "finalized"
                    if adjustment != 0 { move("count_adjustment", "\(adjustment)") }
                    result = ["status": "finalized", "adjustment": "\(adjustment)", "onHand": "\(onHand)"]
                }
            default: XCTFail("Unexpected command \(command)")
            }
            try after.removeValue(forKey: command)?()
            let answer: [String: Any] = ["result": result]
            return try CountSessionTests.receipt(answer)
        }

        private func openCount(_ payload: JSONValue) throws -> Int {
            guard let index = counts.firstIndex(where: { $0.id == payload["countId"]?.stringValue }), counts[index].status == "open" else {
                throw Self.refused("COUNT_CLOSED")
            }
            return index
        }

        private func page(before sequence: Int?) throws -> IngredientDetail {
            let older = entries.reversed().filter { $0.sequence < sequence ?? .max }
            let page = Array(older.prefix(pageSize))
            return try CountSessionTests.detail(
                onHand: onHand, movements: page.map { ("m\($0.sequence)", $0.kind, $0.quantity, $0.sequence, $0.corrects) },
                next: older.count > page.count ? page.last?.sequence : nil,
                counts: counts.map { ($0.id, $0.status, $0.cutoff, $0.expected, $0.observed) }
            )
        }

        static func refused(_ code: String) -> APIError {
            .server(status: 409, code: code, message: code, reasons: [], retryAfterSeconds: nil)
        }
    }

    nonisolated static func receipt(_ answer: [String: Any]) throws -> CommandReceipt {
        let envelope: [String: Any] = [
            "commandId": "c", "type": "inventory", "status": "committed", "replayed": false, "authority": ["kind": "cloud", "epoch": 1],
            "committedAt": "2026-07-27T12:00:00.000Z",
        ]
        return try RelayJSON.decoder.decode(CommandReceipt.self, from: JSONSerialization.data(withJSONObject: envelope.merging(answer) { $1 }))
    }

    /// The recorded beef, with this history in place of its own.
    nonisolated static func detail(
        onHand: Decimal, movements: [(id: String, kind: String, quantity: Decimal, sequence: Int, corrects: String?)], next: Int? = nil,
        counts: [(id: String, status: String, cutoff: Int, expected: Decimal, observed: Decimal?)] = []
    ) throws -> IngredientDetail {
        var recorded = try JSONSerialization.jsonObject(with: Fixture.data("ingredient-beef")) as? [String: Any] ?? [:]
        var ingredient = recorded["ingredient"] as? [String: Any] ?? [:]
        ingredient["onHand"] = "\(onHand)"
        recorded["ingredient"] = ingredient
        recorded["movements"] = movements.map { entry -> [String: Any] in
            var one: [String: Any] = [
                "id": entry.id, "kind": entry.kind, "quantity": "\(entry.quantity)", "onHandAfter": "0", "sequence": entry.sequence,
                "occurredAt": "2026-07-27T12:00:00.000Z",
            ]
            one["correctsMovementId"] = entry.corrects
            return one
        }
        recorded["nextBeforeSequence"] = next ?? NSNull()
        recorded["counts"] = counts.map { count -> [String: Any] in
            var one: [String: Any] = ["id": count.id, "status": count.status, "cutoffSequence": count.cutoff, "expectedAtCutoff": "\(count.expected)"]
            one["observedQuantity"] = count.observed.map { "\($0)" }
            return one
        }
        return try RelayJSON.decoder.decode(IngredientDetail.self, from: JSONSerialization.data(withJSONObject: recorded))
    }

    private func asked(_ step: CountSession.Step, file: StaticString = #filePath, line: UInt = #line) -> StockMoves? {
        guard case let .ask(moves) = step else {
            XCTFail("Expected the question, got \(step)", file: file, line: line)
            return nil
        }
        return moves
    }

    // MARK: Nothing to ask

    func testNothingMovedSavesWithNoQuestion() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        let step = try await count.save("4.8", unit: "kg")
        XCTAssertEqual(step, .saved(.init(adjustment: "-0.2", onHand: "4.8")))
        XCTAssertEqual(shelf.sent, ["inventory.openCount", "inventory.recordCount", "inventory.finalizeCount"])
        XCTAssertFalse(count.isOpen)
        let discarded = await count.discard()
        XCTAssertTrue(discarded)
        XCTAssertEqual(shelf.sent.count, 3, "closing the sheet after a save sends nothing")
    }

    func testAStartThatWasUndoneIsNoReasonToAsk() async throws {
        let shelf = Shelf()
        shelf.move("consumption", "-0.150") // started before the count: m2
        let count = try await shelf.start()
        shelf.move("consumption", "-0.150") // m4
        shelf.move("consumption", "0.150", corrects: "m4")
        shelf.move("consumption", "0.150", corrects: "m2")
        guard case .saved = try await count.save("5", unit: "kg") else { return XCTFail("Nothing left the shelf") }
    }

    func testATicketBetweenTheLookAndTheSaveIsKept() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.before["inventory.recordCount"] = { shelf.move("consumption", "-0.150") }
        guard case .saved = try await count.save("4.8", unit: "kg") else { return XCTFail("There was nothing to ask yet") }
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.65"))
    }

    // MARK: The question

    func testBeforeKeepsWhatLeftAndAfterKeepsWhatWasTyped() async throws {
        for (answer, expected) in [(CountSession.Answer.before, "4.35"), (.after, "4.8")] {
            let shelf = Shelf()
            let count = try await shelf.start()
            for _ in 0 ..< 3 { shelf.move("consumption", "-0.150") }
            let moves = asked(try await count.save("4.8", unit: "kg"))
            XCTAssertEqual(moves?.sentence(unit: "kg"), "0.450 kg left for tickets while you counted.")
            XCTAssertEqual(shelf.onHand, Decimal(string: "4.55"), "nothing is saved before the answer")
            guard case .saved = try await count.answer(answer) else { return XCTFail("\(answer) should save") }
            XCTAssertEqual(shelf.onHand, Decimal(string: expected), "\(answer)")
            XCTAssertFalse(shelf.counts.contains { $0.status == "open" })
        }
    }

    func testMoreMovedBeforeTheAnswerSavesNothing() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.move("consumption", "-0.150")
        _ = asked(try await count.save("4.8", unit: "kg"))
        shelf.move("consumption", "-0.150")
        let step = try await count.answer(.after)
        XCTAssertEqual(step, .again(.moved))
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.7"))
        _ = await count.discard()
        XCTAssertFalse(shelf.counts.contains { $0.status == "open" }, "closing the sheet leaves no count open")
    }

    func testALongHistoryIsReadBackToWhereTheCountOpened() async throws {
        let shelf = Shelf()
        shelf.pageSize = 2
        let count = try await shelf.start()
        for _ in 0 ..< 5 { shelf.move("consumption", "-0.100") }
        let moves = asked(try await count.save("4", unit: "kg"))
        XCTAssertEqual(moves?.net, Decimal(string: "-0.5"))
    }

    // MARK: Somebody else, and lost connections

    func testABooksCorrectionAloneStartsFromTheTypedAmount() async throws {
        let shelf = Shelf()
        shelf.move("receipt", "3") // m2
        let count = try await shelf.start()
        shelf.move("correction", "-3", corrects: "m2")
        guard case .saved = try await count.save("4.9", unit: "kg") else { return XCTFail("Nothing left the shelf") }
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.9"))
    }

    func testTheAnswerToFinalizeWasLost() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.after["inventory.finalizeCount"] = { throw UnansweredWrite() }
        do {
            _ = try await count.save("4.8", unit: "kg")
            XCTFail("The answer was lost")
        } catch { XCTAssertTrue(error is UnansweredWrite) }
        let step = try await count.save("4.8", unit: "kg")
        XCTAssertEqual(step, .saved(.init(adjustment: nil, onHand: "4.8")), "the same amount again is that save")
        XCTAssertEqual(shelf.sent.filter { $0 == "inventory.finalizeCount" }.count, 1)
    }

    func testTheAnswerToFinalizeWasLostAndTheAmountChanged() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.after["inventory.finalizeCount"] = { throw UnansweredWrite() }
        _ = try? await count.save("4.8", unit: "kg")
        guard case let .saved(saved) = try await count.save("4.5", unit: "kg") else { return XCTFail("The first amount was saved") }
        XCTAssertEqual(saved.earlier, Quantity.display("4.8", unit: "kg"))
        XCTAssertEqual(saved.onHand, "4.8")
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.8"))
    }

    func testLateFinalizationReportsTheFirstAmountEvenIfRetryWasRefused() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.before["inventory.finalizeCount"] = { throw UnansweredWrite() }
        do {
            _ = try await count.save("4.8", unit: "kg")
            XCTFail("The answer was lost")
        } catch { XCTAssertTrue(error is UnansweredWrite) }
        shelf.before["inventory.recordCount"] = {
            shelf.counts[0].status = "finalized"
            shelf.move("count_adjustment", "-0.2")
        }
        let step = try await count.save("4.5", unit: "kg")
        XCTAssertEqual(step, .saved(.init(adjustment: nil, onHand: "4.8", earlier: Quantity.display("4.8", unit: "kg"))))
        XCTAssertEqual(shelf.sent.filter { $0 == "inventory.finalizeCount" }.count, 0)
    }

    func testOtherDeviceFinalizingDuringRecordDoesNotConfirmMyAmount() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.before["inventory.recordCount"] = {
            shelf.counts[0].observed = 4
            shelf.counts[0].status = "finalized"
            shelf.move("count_adjustment", "-1")
        }
        let step = try await count.save("4.5", unit: "kg")
        XCTAssertEqual(step, .again(.closed))
        XCTAssertEqual(shelf.onHand, 4)
    }

    func testAnotherAmountFinalizedAfterRecordIsNotConfirmedAsMine() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.before["inventory.finalizeCount"] = {
            shelf.counts[0].observed = 4
            shelf.counts[0].status = "finalized"
            shelf.move("count_adjustment", "-1")
            throw Shelf.refused("COUNT_ALREADY_FINALIZED")
        }
        let step = try await count.save("4.5", unit: "kg")
        XCTAssertEqual(step, .again(.closed))
        XCTAssertEqual(shelf.onHand, 4)
    }

    func testTheAnswerToDroppingItsOwnCountWasLost() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.move("consumption", "-0.150")
        _ = asked(try await count.save("4.8", unit: "kg"))
        shelf.after["inventory.voidCount"] = { throw UnansweredWrite() }
        _ = try? await count.answer(.after)
        let step = try await count.save("4.8", unit: "kg")
        XCTAssertEqual(step, .again(.interrupted), "no other device is blamed")
    }

    func testADeliveryAndAsMuchUsedIsStillAsked() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.move("receipt", "1")
        shelf.move("consumption", "-1")
        let moves = asked(try await count.save("6", unit: "kg"))
        XCTAssertEqual(moves?.sentence(unit: "kg"), "Stock came in and went out while you counted.")
        XCTAssertEqual(shelf.onHand, 5)
    }

    func testAnotherDeviceEndedTheCount() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.counts[0].status = "void"
        let step = try await count.save("4.8", unit: "kg")
        XCTAssertEqual(step, .again(.closed))
        XCTAssertEqual(shelf.onHand, 5)
    }

    func testTheConnectionIsLostBetweenTheTwoCounts() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.move("consumption", "-0.150")
        _ = asked(try await count.save("4.8", unit: "kg"))
        shelf.before["inventory.openCount"] = { throw APIError.unreachable }
        let step = try await count.answer(.after)
        XCTAssertEqual(step, .again(.interrupted))
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.85"))
    }

    func testAFailedSaveCanBeTriedAgain() async throws {
        let shelf = Shelf()
        let count = try await shelf.start()
        shelf.before["inventory.recordCount"] = { throw APIError.unreachable }
        do {
            _ = try await count.save("4.8", unit: "kg")
            XCTFail("It was not sent")
        } catch { XCTAssertEqual(error as? APIError, .unreachable) }
        XCTAssertTrue(count.isOpen)
        guard case .saved = try await count.save("4.8", unit: "kg") else { return XCTFail("The second try goes through") }
        XCTAssertEqual(shelf.onHand, Decimal(string: "4.8"))
    }

    func testStartingOverDropsTheCountThatWasLeftOpen() async throws {
        let shelf = Shelf()
        let first = try await shelf.start()
        do {
            _ = try await shelf.start()
            XCTFail("One count at a time")
        } catch { XCTAssertEqual((error as? APIError)?.code, "COUNT_ALREADY_OPEN") }
        let second = try await shelf.start(dropping: first.countId)
        XCTAssertNotEqual(second.countId, first.countId)
        _ = await second.discard()
        let third = try await shelf.start(dropping: second.countId)
        XCTAssertTrue(third.isOpen, "somebody else ended the old one meanwhile")
    }

    // MARK: Who finalizes

    func testWithoutTheRightToCorrectStockTheAmountWaits() async throws {
        let shelf = Shelf()
        let count = try await shelf.start(finalizes: false)
        let step = try await count.save("4.8", unit: "kg")
        XCTAssertEqual(step, .saved(.init(waits: true)))
        XCTAssertEqual(shelf.onHand, 5)
        _ = await count.discard()
        XCTAssertEqual(shelf.counts[0].status, "open", "the owner still has to finalize it")
    }

    func testACountOpenedEarlierIsFinishedFromWhereItOpened() async throws {
        let shelf = Shelf()
        let started = try await shelf.start()
        shelf.move("receipt", "2")
        let open = try await shelf.server.read(nil).counts[0]
        let count = CountSession(resuming: open, ingredientId: "beef", finalizes: true, server: shelf.server)
        _ = await count.discard()
        XCTAssertEqual(shelf.counts[0].status, "open", "canceling leaves an earlier count as it was")
        let moves = asked(try await count.save("4.8", unit: "kg"))
        XCTAssertEqual(moves?.sentence(unit: "kg"), "2.000 kg came in while you counted.")
        _ = try await count.answer(.before)
        XCTAssertEqual(shelf.onHand, Decimal(string: "6.8"))
        XCTAssertEqual(started.countId, count.countId)
    }

    // MARK: The words and the list

    func testTheQuestionSaysWhatHappened() throws {
        func sentence(_ moves: [(String, String)]) throws -> String {
            let entries = moves.enumerated().map { (id: "m\($0.offset)", kind: $0.element.0, quantity: Decimal(string: $0.element.1)!, sequence: $0.offset + 10, corrects: String?.none) }
            return StockMoves(try Self.detail(onHand: 1, movements: entries).movements, after: 9).sentence(unit: "each")
        }
        XCTAssertEqual(try sentence([("consumption", "-3")]), "3 each left for tickets while you counted.")
        XCTAssertEqual(try sentence([("spoilage", "-1")]), "1 each went to waste while you counted.")
        XCTAssertEqual(try sentence([("consumption", "-3"), ("receipt", "10")]), "On hand went up by 7 each while you counted.")
        XCTAssertEqual(try sentence([("consumption", "-3"), ("spoilage", "-1")]), "On hand went down by 4 each while you counted.")
    }

    func testAnUnfinishedCountSaysWhatIsLost() {
        XCTAssertEqual(OwnerWords.unfinishedCount(by: "Ana", amount: "4.800 kg"), "Ana counted 4.800 kg. If you start over, that amount is discarded.")
        XCTAssertEqual(OwnerWords.unfinishedCount(by: nil, amount: nil), "Somebody started it and hasn’t saved an amount. If you start over, that count is discarded.")
    }

    func testWhatRunsLowComesFirst() throws {
        let list = try Fixture.decode(InventoryList.self, "inventory")
        XCTAssertEqual(list.checkFirst.count + list.theRest.count, list.ingredients.count, "every ingredient is in one place")
        XCTAssertTrue(list.checkFirst.allSatisfy(\.needsALook))
        XCTAssertFalse(list.theRest.contains(where: \.needsALook))
    }
}

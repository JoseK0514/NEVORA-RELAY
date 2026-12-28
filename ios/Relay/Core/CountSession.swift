import Foundation

/// One count of one ingredient, from the tap on Count to the end of Save, while the kitchen works on.
///
/// The server notes where the stock history stands when the count opens. On Save the app reads what
/// moved since. If nothing did, the amount is saved. If something did, it asks once:
/// - Counted before: the same count is finished. The server keeps what moved since it opened.
/// - Counted after: that count is dropped and one that starts now is finished with the typed amount.
///
/// Both are finished by the server from the place where they opened, so what moves between the look
/// and the save is never lost. `backend/test/domain/count-while-cooking.test.ts` sends these commands.
@MainActor
final class CountSession: Identifiable {
    /// The two things it asks of the server.
    struct Server {
        let send: @MainActor (_ command: String, _ payload: JSONValue) async throws -> CommandReceipt
        /// The ingredient with its history, newest first, from before that entry when there is one.
        let read: @MainActor (_ beforeSequence: Int?) async throws -> IngredientDetail
    }

    enum Answer { case before, after }

    enum Step: Equatable {
        case saved(Saved)
        case ask(StockMoves)
        /// Nothing was saved, and the shelf has to be counted again.
        case again(Again)
    }

    struct Saved: Equatable {
        /// How far on hand was off. Nil while the count waits for somebody who may finalize it.
        var adjustment: String?
        var onHand: String?
        var waits = false
        /// Set when an earlier Save went through, although its answer never came, and another amount
        /// was typed since: the one that was saved.
        var earlier: String?
    }

    enum Again: Equatable {
        case notSure
        /// More moved between the question and its answer.
        case moved
        /// An earlier entry was reversed meanwhile.
        case booksChanged
        /// Finished or discarded on another device.
        case closed
        /// The first count was dropped and the next one could not be opened.
        case interrupted

        var words: String {
            switch self {
            case .notSure: return String(localized: "Count the shelf once more, then save.")
            case .moved: return String(localized: "More stock moved before you answered. Count once more.")
            case .booksChanged: return String(localized: "Somebody corrected this ingredient while you counted. Count once more.")
            case .closed: return String(localized: "Somebody finished or discarded this count on another device. Check what is on hand first.")
            case .interrupted: return String(localized: "The connection was lost. Count once more when it is back.")
            }
        }
    }

    private struct Typed: Equatable {
        let quantity: String
        let unit: String
    }

    let ingredientId: String
    /// Whether this person may finalize. Without it the amount waits for an owner or manager.
    let finalizes: Bool
    /// Opened here, so canceling drops it. One that was open before stays.
    private(set) var startedHere: Bool
    private(set) var countId: String
    private(set) var isOpen = true
    private var cutoff: Int
    private let server: Server
    /// Keep the server's base-unit amount alongside what was entered (which may be in another unit).
    private var sent: (typed: Typed, observed: Decimal?)?
    /// This session began to drop its own count, so finding it dropped is nobody else's doing.
    private var dropping = false
    /// What was typed when the question came up, and the last entry the answer is about.
    private var asked: (typed: Typed, lastEntry: Int)?

    nonisolated let id = UUID()

    /// Goes on with a count that is open already.
    init(resuming count: IngredientDetail.Count, ingredientId: String, finalizes: Bool, server: Server) {
        self.ingredientId = ingredientId
        self.finalizes = finalizes
        self.server = server
        countId = count.id
        cutoff = count.cutoffSequence
        startedHere = false
    }

    private init(opened: (id: String, cutoff: Int), ingredientId: String, finalizes: Bool, server: Server) {
        self.ingredientId = ingredientId
        self.finalizes = finalizes
        self.server = server
        countId = opened.id
        cutoff = opened.cutoff
        startedHere = true
    }

    /// Opens a count now. `old` is one that was left open and is dropped for it.
    static func start(ingredientId: String, finalizes: Bool, dropping old: String? = nil, server: Server) async throws -> CountSession {
        if let old {
            do { try await drop(old, server) } catch let error as APIError where error.code == "COUNT_CLOSED" {
                // Somebody else ended it meanwhile, which is what was wanted.
            }
        }
        return CountSession(opened: try await open(ingredientId, server), ingredientId: ingredientId, finalizes: finalizes, server: server)
    }

    /// Save was tapped. An error means that nothing is known to be saved, and Save can be tapped again.
    func save(_ quantity: String, unit: String) async throws -> Step {
        let typed = Typed(quantity: quantity, unit: unit)
        let detail = try await history(downTo: cutoff)
        if let ended = closedStep(detail.counts, detail.ingredient, typed) { return ended }
        let moves = StockMoves(detail.movements, after: cutoff)
        let lastEntry = max(cutoff, detail.movements.first?.sequence ?? 0)
        if moves.happened {
            asked = (typed, lastEntry)
            return .ask(moves)
        }
        return moves.booksChanged ? try await startOver(typed, since: lastEntry) : try await finish(typed)
    }

    /// The question was answered.
    func answer(_ answer: Answer) async throws -> Step {
        guard let asked else { return .again(.notSure) }
        switch answer {
        case .before: return try await finish(asked.typed)
        case .after: return try await startOver(asked.typed, since: asked.lastEntry)
        }
    }

    /// The sheet closed without saving. False when the count may still be open.
    func discard() async -> Bool {
        guard isOpen, startedHere else { return true }
        do {
            try await Self.drop(countId, server)
            isOpen = false
            return true
        } catch {
            return (error as? APIError)?.code == "COUNT_CLOSED"
        }
    }

    /// What was typed is the shelf as it was at `lastEntry`: a count that opens now stands for that as
    /// long as nothing moved in between. If something did, a sum would go wrong when a cook undoes a
    /// Start, so nothing is saved and nothing is guessed.
    private func startOver(_ typed: Typed, since lastEntry: Int) async throws -> Step {
        dropping = true
        try await Self.drop(countId, server)
        isOpen = false
        do {
            let next = try await Self.open(ingredientId, server)
            (countId, cutoff, isOpen, startedHere) = (next.id, next.cutoff, true, true)
            dropping = false
            sent = nil
            asked = nil
            let detail = try await history(downTo: lastEntry)
            guard !StockMoves(detail.movements, after: lastEntry, upTo: cutoff).happened else { return .again(.moved) }
        } catch {
            return .again(.interrupted)
        }
        return try await finish(typed)
    }

    private func closedStep(_ counts: [IngredientDetail.Count], _ ingredient: IngredientDetail.Ingredient, _ typed: Typed) -> Step? {
        if let mine = counts.first(where: { $0.id == countId }), mine.status != "open" {
            isOpen = false
            // The answer to the last try was lost on its way, and the count went through.
            if let sent, mine.status == "finalized", let observed = sent.observed,
               Quantity.decimal(mine.observedQuantity) == observed {
                return .saved(Saved(adjustment: mine.adjustment, onHand: ingredient.onHand,
                                    earlier: sent.typed == typed ? nil : Quantity.display(sent.typed.quantity, unit: sent.typed.unit)))
            }
            if sent != nil, mine.status == "needs_recount" { return .again(.booksChanged) }
            if dropping { return .again(.interrupted) }
            return .again(.closed)
        }
        return nil
    }

    private func finish(_ typed: Typed) async throws -> Step {
        let receipt: CommandReceipt
        do {
            let record = try await server.send("inventory.recordCount", [
                "countId": .string(countId), "observedQuantity": .string(typed.quantity), "unit": .string(typed.unit), "timing": "confirmed",
            ])
            // Only a successful record can be the amount finalized by a late response.
            sent = (typed, Quantity.decimal(record.result["observedQuantity"]?.stringValue))
            guard finalizes else {
                isOpen = false
                return .saved(Saved(waits: true))
            }
            receipt = try await server.send("inventory.finalizeCount", ["countId": .string(countId)])
        } catch let error as APIError where error.code == "COUNT_CLOSED" || error.code == "COUNT_ALREADY_FINALIZED" {
            let detail = try await server.read(nil)
            guard let ended = closedStep(detail.counts, detail.ingredient, typed) else { throw error }
            return ended
        }
        isOpen = false
        if receipt.result["status"]?.stringValue == "needs_recount" { return .again(.booksChanged) }
        return .saved(Saved(adjustment: receipt.result["adjustment"]?.stringValue, onHand: receipt.result["onHand"]?.stringValue))
    }

    /// The ingredient with every entry after `sequence`. The first page nearly always has them all.
    private func history(downTo sequence: Int) async throws -> (ingredient: IngredientDetail.Ingredient, counts: [IngredientDetail.Count], movements: [IngredientDetail.Movement]) {
        let first = try await server.read(nil)
        var movements = first.movements
        var next = first.nextBeforeSequence
        while let before = next, before > sequence {
            let page = try await server.read(before)
            movements += page.movements
            next = page.nextBeforeSequence
        }
        return (first.ingredient, first.counts, movements)
    }

    private static func open(_ ingredientId: String, _ server: Server) async throws -> (id: String, cutoff: Int) {
        let receipt = try await server.send("inventory.openCount", ["ingredientId": .string(ingredientId)])
        guard let id = receipt.result["countId"]?.stringValue, let cutoff = receipt.result["cutoffSequence"]?.intValue else {
            throw APIError.unreadable("inventory.openCount")
        }
        return (id, cutoff)
    }

    private static func drop(_ countId: String, _ server: Server) async throws {
        _ = try await server.send("inventory.voidCount", ["countId": .string(countId), "reason": .string(String(localized: "Ended without saving"))])
    }
}

import Foundation

// What the stock screens work out for themselves: which ingredients come first, and what moved
// while somebody was counting. The server keeps the stock; this only decides what is said and asked.

extension InventoryList {
    /// What to look at first: below zero, then running low, then what a recovery left to review.
    var checkFirst: [Ingredient] {
        ["negative", "low", "ok"].flatMap { level in ingredients.filter { $0.status == level && $0.needsALook } }
    }

    /// The rest, by name as the server sends them.
    var theRest: [Ingredient] { ingredients.filter { !$0.needsALook } }

    /// Dishes that sell without changing the stock.
    var withoutRecipe: Int { missingCoverage.filter(\.missingRecipe).count }
}

extension InventoryList.Ingredient {
    var needsALook: Bool { status == "negative" || status == "low" || quarantined }
}

/// What left the shelf or came in between two places in the stock history.
struct StockMoves: Equatable {
    enum Cause: Equatable { case tickets, waste, deliveries, several }

    /// Below zero when more left than came in.
    let net: Decimal
    /// Whether anything moved at all. A delivery and as much used add up to nothing, and still
    /// somebody may have counted between the two.
    let happened: Bool
    let cause: Cause
    /// Somebody put the books right meanwhile. Nothing left the shelf for it, but a count that was
    /// open then can no longer be finished: what it expected is not true any more.
    let booksChanged: Bool

    private static let bookEntries: Set<String> = ["correction", "count_adjustment", "recovery_adjustment"]

    /// The entries after `start`, up to and including `end`.
    init(_ entries: [IngredientDetail.Movement], after start: Int, upTo end: Int = .max) {
        let window = entries.filter { $0.sequence > start && $0.sequence <= end }
        // A Start that was undone and a delivery that was reversed never moved anything. That holds
        // for one from before the window too: what was counted is what is there.
        let takenBack = Set(window.compactMap(\.correctsMovementId))
        let real = window.filter { !Self.bookEntries.contains($0.kind) && $0.correctsMovementId == nil && !takenBack.contains($0.id) }
        happened = !real.isEmpty
        net = real.compactMap { Quantity.decimal($0.quantity) }.reduce(0, +)
        booksChanged = window.contains { Self.bookEntries.contains($0.kind) }
        switch Set(real.map(\.kind)) {
        case ["consumption"]: cause = .tickets
        case ["spoilage"]: cause = .waste
        case ["receipt"], ["opening"]: cause = .deliveries
        default: cause = .several
        }
    }

    /// What happened, for the person who was counting meanwhile.
    func sentence(unit: String) -> String {
        let amount = Quantity.display("\(net.magnitude)", unit: unit)
        switch cause {
        case .tickets: return String(localized: "\(amount) left for tickets while you counted.")
        case .waste: return String(localized: "\(amount) went to waste while you counted.")
        case .deliveries: return String(localized: "\(amount) came in while you counted.")
        case .several:
            if net == 0 { return String(localized: "Stock came in and went out while you counted.") }
            return net < 0 ? String(localized: "On hand went down by \(amount) while you counted.") : String(localized: "On hand went up by \(amount) while you counted.")
        }
    }
}

extension OwnerWords {
    /// A count that was left open, before a new one takes its place.
    static func unfinishedCount(by person: String?, amount: String?) -> String {
        let who = person ?? String(localized: "Somebody")
        guard let amount else { return String(localized: "\(who) started it and hasn’t saved an amount. If you start over, that count is discarded.") }
        return String(localized: "\(who) counted \(amount). If you start over, that amount is discarded.")
    }
}

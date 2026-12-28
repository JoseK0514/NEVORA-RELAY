import Foundation

/// What Today says about stock: one row, whatever the number of ingredients.
struct StockNeed: Equatable {
    let text: String
    let belowZero: Bool
    /// Set when it is about one ingredient, which then opens by itself.
    let ingredient: Today.LowItem?

    static func == (a: StockNeed, b: StockNeed) -> Bool {
        a.text == b.text && a.belowZero == b.belowZero && a.ingredient?.id == b.ingredient?.id
    }

    /// `problems` are already rows of their own, so an ingredient below zero is not said twice.
    static func from(_ today: Today, problems: [ExceptionList.Item]) -> StockNeed? {
        let told = Set(problems.filter { $0.type == "NEGATIVE_STOCK" && $0.sourceType == "ingredient" }.compactMap(\.sourceId))
        let left = today.low.filter { !told.contains($0.ingredientId) }
        if today.low.isEmpty {
            // Someone who may not see the stock list still reads that there is something.
            guard today.numbers.runningLow > 0 else { return nil }
            return StockNeed(text: many(today.numbers.runningLow), belowZero: false, ingredient: nil)
        }
        guard let first = left.first else { return nil }
        let below = left.contains { $0.status == "negative" }
        guard left.count == 1 else { return StockNeed(text: many(left.count), belowZero: below, ingredient: nil) }
        return StockNeed(text: below ? String(localized: "Below zero: \(first.name)") : String(localized: "Running low: \(first.name)"),
                         belowZero: below, ingredient: first)
    }

    private static func many(_ count: Int) -> String {
        count == 1 ? String(localized: "1 ingredient is running low") : String(localized: "\(count) ingredients are running low")
    }
}

extension Today {
    /// Orders that reached the kitchen today. A replacement belongs to its order.
    var orders: Int { Set(tickets.map(\.orderId)).count }
}

/// A single five-row budget for the whole section, including the link to close problems.
struct NeedsYouLayout {
    let alertCount: Int
    let problemCount: Int
    let showsSetup: Bool
    let showsStock: Bool
    let showsDetails: Bool
    let totalRows: Int
    let hasMore: Bool

    var rowCount: Int {
        alertCount + problemCount + (showsSetup ? 1 : 0) + (showsStock ? 1 : 0) + (showsDetails ? 1 : 0)
    }

    init(alerts: Int, problems: Int, setupFirst: Bool, setup: Bool, stock: Bool, expanded: Bool) {
        let others = alerts + (setup ? 1 : 0) + (stock ? 1 : 0)
        totalRows = others + problems + (problems > 0 ? 1 : 0)
        hasMore = totalRows > 5
        if expanded || !hasMore {
            alertCount = alerts
            problemCount = problems
            showsSetup = setup
            showsStock = stock
            showsDetails = problems > 0
            return
        }
        // Keep the first actionable problem visible even on a busy day.
        problemCount = min(problems, ExceptionList.Item.rows(beside: others))
        let available = 5 - problemCount
        alertCount = min(alerts, available - (setup && setupFirst ? 1 : 0))
        showsSetup = setup && (setupFirst || alerts + (stock ? 1 : 0) < available)
        showsStock = stock && alertCount + (showsSetup ? 1 : 0) < available
        showsDetails = problems > 0 && others < available
    }
}

extension ExceptionList.Item {
    /// How many problems have a row of their own beside `others`: five rows in all, so the numbers
    /// below stay in sight. The rest are one tap away.
    static func rows(beside others: Int) -> Int { min(3, max(1, 5 - others)) }

    /// What keeps a ticket from being cooked comes before what is about stock. Otherwise as the
    /// server sends them, the newest first.
    static func urgentFirst(_ problems: [ExceptionList.Item]) -> [ExceptionList.Item] {
        let holdsATicket: Set<String> = ["ORDER_INTAKE_FAILED", "RECONCILIATION_FAILED", "UNROUTED_ITEM", "AMBIGUOUS_REVISION"]
        return problems.filter { holdsATicket.contains($0.type) } + problems.filter { !holdsATicket.contains($0.type) }
    }
}

extension ProblemFix {
    /// The step as the words of its button.
    var action: String {
        switch self {
        case .chooseStations: return String(localized: "Choose its station")
        case .refreshMenu: return String(localized: "Update the menu from the POS")
        case .writeRecipe: return String(localized: "Add its recipe")
        case .editRecipe: return String(localized: "Open its recipe")
        case .checkStock: return String(localized: "Count or add stock")
        case .countStock: return String(localized: "Count its ingredients")
        }
    }

    var symbol: String {
        switch self {
        case .chooseStations: return "arrow.triangle.branch"
        case .refreshMenu: return "arrow.down.circle"
        case .writeRecipe, .editRecipe: return "book"
        case .checkStock, .countStock: return "shippingbox"
        }
    }
}

#if RELAY_SAMPLES || DEBUG
import Foundation

/// Acceptance includes local practice. Debug opts in only for targeted simulator tests.
enum SampleAccount: String, CaseIterable, Identifiable {
    case empty, orders
    var id: Self { self }

    static var enabled: Bool {
        #if RELAY_SAMPLES
        true
        #else
        AppConfig.isUITesting && ProcessInfo.processInfo.arguments.contains("-relay-samples")
        #endif
    }

    static var reminder: String { practice("No password needed. Practice changes are cleared when you leave.") }
    static var pickerTitle: String { practice("Choose an account") }

    var title: String {
        switch self {
        case .empty: practice("Empty kitchen")
        case .orders: practice("Lunch at Sol Café")
        }
    }

    var detail: String {
        switch self {
        case .empty: practice("Start with no orders, dishes or ingredients.")
        case .orders: practice("Try two orders, two dishes and three ingredients.")
        }
    }
}

/// Only this value holds practice data. It has no API client, session, or persistence.
struct SampleKitchen {
    struct Ingredient: Identifiable {
        let id: Int
        let name: String
        var count: Int
    }

    struct Dish: Identifiable {
        let id: Int
        let name: String
        let ingredients: Set<Int>
    }

    struct Ticket: Identifiable {
        enum Stage { case waiting, cooking, ready, served }
        let id: Int
        let dish: Dish
        var stage = Stage.waiting
    }

    let account: SampleAccount
    private(set) var stock: [Ingredient] = []
    private(set) var menu: [Dish] = []
    private(set) var orders: [Ticket] = []
    var active: [Ticket] { orders.filter { $0.stage != .served } }

    init(_ account: SampleAccount) {
        self.account = account
        guard account == .orders else { return }
        addIngredient(practice("Burger buns"), count: 8)
        addIngredient(practice("Burger patties"), count: 8)
        addIngredient(practice("Cheese slices"), count: 6)
        addDish(practice("Burger"), ingredients: [0, 1])
        addDish(practice("Cheeseburger"), ingredients: [0, 1, 2])
        send(0)
        send(1)
    }

    @discardableResult mutating func addIngredient(_ text: String, count: Int) -> Bool {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...50).contains(name.count), (0...999).contains(count),
              !stock.contains(where: { $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }) else { return false }
        stock.append(Ingredient(id: stock.count, name: name, count: count))
        return true
    }

    @discardableResult mutating func addDish(_ text: String, ingredients: Set<Int>) -> Bool {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...50).contains(name.count), !ingredients.isEmpty, ingredients.allSatisfy(stock.indices.contains),
              !menu.contains(where: { $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }) else { return false }
        menu.append(Dish(id: menu.count, name: name, ingredients: ingredients))
        return true
    }

    mutating func restock(_ id: Int, by amount: Int) -> Bool {
        guard stock.indices.contains(id), (1...999).contains(amount) else { return false }
        stock[id].count += amount
        return true
    }

    @discardableResult mutating func send(_ dish: Int) -> Bool {
        guard menu.indices.contains(dish) else { return false }
        orders.append(Ticket(id: 101 + orders.count, dish: menu[dish]))
        return true
    }

    /// A stale button cannot advance twice or consume another serving.
    mutating func advance(_ id: Int, from stage: Ticket.Stage) -> Bool {
        guard let index = orders.firstIndex(where: { $0.id == id }), orders[index].stage == stage else { return false }
        switch stage {
        case .waiting:
            let recipe = orders[index].dish.ingredients
            guard recipe.allSatisfy({ stock[$0].count > 0 }) else { return false }
            for item in recipe { stock[item].count -= 1 }
            orders[index].stage = .cooking
        case .cooking: orders[index].stage = .ready
        case .ready: orders[index].stage = .served
        case .served: return false
        }
        return true
    }
}

/// Internal copy lives in the iOS practice catalog, separate from the shared web/app strings.
func practice(_ key: String.LocalizationValue) -> String {
    String(localized: key, table: "Practice")
}
#endif

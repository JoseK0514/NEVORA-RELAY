import Foundation

/// The menu as one page shows it: every dish under its category, with the stations it goes to and
/// what its recipe uses. Made from two answers, `/menu` and `/recipes`.
struct MenuBook {
    enum Show: Hashable { case all, withoutRecipe }

    struct Category: Identifiable {
        let category: MenuCatalog.Category
        let dishes: [MenuCatalog.Item]
        var id: String { category.id }
    }

    /// What still needs a station: a whole category while none of its dishes has one, else the dish.
    enum Waiting: Identifiable {
        case category(MenuCatalog.Category)
        case dish(MenuCatalog.Item)

        var id: String {
            switch self {
            case let .category(category): return "category-\(category.id)"
            case let .dish(dish): return dish.id
            }
        }
    }

    let menu: MenuCatalog
    let categories: [Category]
    let waiting: [Waiting]
    /// By id. Nil when they could not be read, or this person may not see them.
    let recipes: [String: RecipeList.Recipe]?

    init(menu: MenuCatalog, recipes: RecipeList?) {
        self.menu = menu
        self.recipes = recipes.map { Dictionary($0.recipes.map { ($0.id, $0) }) { first, _ in first } }
        let byCategory = Dictionary(grouping: menu.items, by: \.category)
        categories = menu.categories.map { Category(category: $0, dishes: byCategory[$0.name] ?? []) }
        waiting = categories.flatMap { section -> [Waiting] in
            let without = section.dishes.filter(\.stationIds.isEmpty)
            if section.dishes.count > 1, without.count == section.dishes.count { return [.category(section.category)] }
            return without.map(Waiting.dish)
        }
    }

    var tracked: Int { menu.items.filter { $0.recipeId != nil }.count }

    func recipe(of dish: MenuCatalog.Item) -> RecipeList.Recipe? { dish.recipeId.flatMap { recipes?[$0] } }

    /// What one portion uses, by name. The recipe's own name while its ingredients are not known here.
    func uses(_ dish: MenuCatalog.Item) -> String? {
        guard dish.recipeId != nil else { return nil }
        let names = recipe(of: dish)?.components.map(\.ingredient) ?? []
        return names.isEmpty ? dish.recipeName ?? String(localized: "Current recipe") : names.joined(separator: " · ")
    }

    /// The other dishes this recipe is for: a change to it is a change for them too.
    func alsoUsing(_ recipeId: String, besides dish: MenuCatalog.Item) -> [String] {
        menu.items.filter { $0.recipeId == recipeId && $0.id != dish.id }.map(\.fullName)
    }

    func stations(_ ids: [String]) -> String {
        ids.compactMap { id in menu.stations.first { $0.id == id }?.label }.joined(separator: " + ")
    }

    /// The stations every dish of a category goes to. Nil when they differ, or while there are none.
    func shared(_ category: MenuCatalog.Category) -> String? {
        guard let ids = category.stationIds, !ids.isEmpty else { return nil }
        return stations(ids)
    }

    /// The dishes that match what was typed, by their name, their variation or their category.
    func categories(matching words: String, show: Show) -> [Category] {
        categories.compactMap { section in
            let whole = words.isEmpty || (section.category.name?.localizedStandardContains(words) ?? false)
            let dishes = section.dishes.filter { (show == .all || $0.recipeId == nil) && (whole || $0.fullName.localizedStandardContains(words)) }
            return dishes.isEmpty ? nil : Category(category: section.category, dishes: dishes)
        }
    }
}

extension MenuCatalog.Item {
    /// "Burger (Large)".
    var fullName: String { variationName.map { "\(name) (\($0))" } ?? name }
}

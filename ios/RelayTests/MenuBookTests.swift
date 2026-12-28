import XCTest

@testable import Relay

/// The menu on one page: what needs a station, what a dish uses, and what a search finds.
final class MenuBookTests: XCTestCase {
    private func dish(_ name: String, _ category: String?, stations: [String] = [], recipe: String? = nil, variation: String? = nil) -> MenuCatalog.Item {
        MenuCatalog.Item(id: "id-\(name)-\(variation ?? "")", externalItemId: name, name: name, variationName: variation, quantityKind: "count", recipeId: recipe,
                         recipeName: recipe.map { "Recipe \($0)" }, stationIds: stations, ready: true, category: category)
    }

    private func book(_ dishes: [MenuCatalog.Item], recipes: RecipeList? = nil) throws -> MenuBook {
        let fixture = try Fixture.decode(MenuCatalog.self, "menu")
        var names: [String?] = []
        for dish in dishes where !names.contains(dish.category) { names.append(dish.category) }
        let categories = names.map { name in
            let its = dishes.filter { $0.category == name }
            let same = its.allSatisfy { $0.stationIds == its[0].stationIds }
            return MenuCatalog.Category(name: name, items: its.count, routed: its.filter { !$0.stationIds.isEmpty }.count, stationIds: same ? its[0].stationIds : nil)
        }
        return MenuBook(menu: MenuCatalog(items: dishes, modifiers: [], stations: fixture.stations, categories: categories), recipes: recipes)
    }

    func testEveryDishOfTheRecordedMenuIsOnThePageOnce() throws {
        let menu = try Fixture.decode(MenuCatalog.self, "menu")
        let book = MenuBook(menu: menu, recipes: try Fixture.decode(RecipeList.self, "recipes"))
        XCTAssertEqual(book.categories.flatMap(\.dishes).map(\.id).sorted(), menu.items.map(\.id).sorted())
        for item in menu.items where item.recipeId != nil {
            XCTAssertEqual(book.uses(item), book.recipe(of: item)?.components.map(\.ingredient).joined(separator: " · "))
        }
    }

    func testAWholeCategoryWithoutStationsIsOneRow() throws {
        let book = try book([
            dish("Burger", "Burgers"), dish("Cheeseburger", "Burgers"),
            dish("Fries", "Sides", stations: ["x"]), dish("Salad", "Sides"),
            dish("Soup", nil),
        ])
        XCTAssertEqual(book.waiting.map(\.id), ["category-Burgers", "id-Salad-", "id-Soup-"])
        XCTAssertTrue(try self.book([dish("Fries", "Sides", stations: ["x"])]).waiting.isEmpty)
    }

    func testTheRecipeIsNamedWhenItsIngredientsAreNotKnown() throws {
        let book = try book([dish("Burger", "Burgers", recipe: "r1"), dish("Soup", nil), dish("Double", "Burgers", recipe: "r1")])
        XCTAssertEqual(book.uses(book.menu.items[0]), "Recipe r1")
        XCTAssertNil(book.uses(book.menu.items[1]))
        XCTAssertEqual(book.tracked, 2)
        XCTAssertEqual(book.alsoUsing("r1", besides: book.menu.items[0]), ["Double"])
    }

    func testSearchFindsADishItsVariationAndItsCategory() throws {
        let book = try book([
            dish("Burger", "Burgers", recipe: "r1"), dish("Cheeseburger", "Burgers"),
            dish("Soda", "Drinks", variation: "Large"), dish("Crème brûlée", nil),
        ])
        func found(_ words: String, _ show: MenuBook.Show = .all) -> [String] { book.categories(matching: words, show: show).flatMap(\.dishes).map(\.name) }
        XCTAssertEqual(found(""), ["Burger", "Cheeseburger", "Soda", "Crème brûlée"])
        XCTAssertEqual(found("drink"), ["Soda"])
        XCTAssertEqual(found("large"), ["Soda"])
        XCTAssertEqual(found("creme"), ["Crème brûlée"])
        XCTAssertEqual(found("burger", .withoutRecipe), ["Cheeseburger"])
        XCTAssertEqual(found("pizza"), [])
    }

    func testStationsAreNamedOnceForACategoryThatSharesThem() throws {
        let stations = try Fixture.decode(MenuCatalog.self, "menu").stations
        let first = stations[0], second = stations[1]
        let book = try book([
            dish("Burger", "Burgers", stations: [first.id, second.id]), dish("Cheeseburger", "Burgers", stations: [first.id, second.id]),
            dish("Fries", "Sides", stations: [first.id]), dish("Salad", "Sides", stations: [second.id]),
            dish("Soup", nil),
        ])
        XCTAssertEqual(book.shared(book.categories[0].category), "\(first.label) + \(second.label)")
        XCTAssertNil(book.shared(book.categories[1].category), "they differ")
        XCTAssertNil(book.shared(book.categories[2].category), "there are none")
    }
}

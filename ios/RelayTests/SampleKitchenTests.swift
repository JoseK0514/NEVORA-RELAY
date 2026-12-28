#if DEBUG || RELAY_SAMPLES
import XCTest
@testable import Relay

final class SampleKitchenTests: XCTestCase {
    func testPresetSizesAndFreshState() {
        let empty = SampleKitchen(.empty)
        XCTAssertTrue(empty.stock.isEmpty && empty.menu.isEmpty && empty.orders.isEmpty)
        var lunch = SampleKitchen(.orders)
        XCTAssertEqual(lunch.stock.count, 3)
        XCTAssertEqual(lunch.menu.count, 2)
        XCTAssertEqual(lunch.orders.map(\.id), [101, 102])
        XCTAssertFalse(lunch.advance(101, from: .ready))
        XCTAssertTrue(lunch.advance(101, from: .waiting))
        XCTAssertFalse(lunch.advance(101, from: .waiting))
        XCTAssertEqual(lunch.stock.map(\.count), [7, 7, 6])
        XCTAssertTrue(lunch.advance(101, from: .cooking))
        XCTAssertTrue(lunch.advance(101, from: .ready))
        XCTAssertFalse(lunch.advance(101, from: .served))
        XCTAssertEqual(lunch.stock.map(\.count), [7, 7, 6])
        XCTAssertEqual(lunch.active.count, 1)
        XCTAssertEqual(SampleKitchen(.orders).stock.first?.count, 8)
        XCTAssertTrue(empty.orders.isEmpty)
    }

    func testBuildFromEmptyAndPreventNegativeStock() {
        var kitchen = SampleKitchen(.empty)
        XCTAssertFalse(kitchen.addIngredient("  ", count: 1))
        XCTAssertTrue(kitchen.addIngredient(" Bread ", count: 1))
        XCTAssertFalse(kitchen.addIngredient("bread", count: 1))
        XCTAssertFalse(kitchen.addDish("Toast", ingredients: [5]))
        XCTAssertTrue(kitchen.addDish("Toast", ingredients: [0]))
        XCTAssertTrue(kitchen.send(0))
        XCTAssertTrue(kitchen.send(0))
        XCTAssertTrue(kitchen.advance(101, from: .waiting))
        XCTAssertFalse(kitchen.advance(102, from: .waiting))
        XCTAssertEqual(kitchen.stock[0].count, 0)
        XCTAssertTrue(kitchen.restock(0, by: 2))
        XCTAssertTrue(kitchen.advance(102, from: .waiting))
        XCTAssertEqual(kitchen.stock[0].count, 1)
    }
}
#endif

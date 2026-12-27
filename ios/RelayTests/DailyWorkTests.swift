#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import Relay

/// The recipe of a menu item, while the list of recipes may be missing.
final class RecipeLinkTests: XCTestCase {
    private let burger = RecipeLink.Choice(id: "r1", name: "Burger")
    private let fries = RecipeLink.Choice(id: "r2", name: "Fries")

    func testARecipeStaysChosenAndIsNotSentWhileTheListCouldNotBeRead() {
        let link = RecipeLink(recipeId: "r1", recipeName: "Burger")
        XCTAssertFalse(link.loaded)
        XCTAssertEqual(link.chosen, "r1")
        XCTAssertEqual(link.choices, [burger], "the one it has is named, never “no recipe”")
        XCTAssertNil(link.change, "saving the stations says nothing about the recipe")
        var tapped = link
        tapped.chosen = ""
        XCTAssertNil(tapped.change, "and nothing can take it away before the list was read")
    }

    func testOnlyAChoiceThatDiffersIsSent() {
        var link = RecipeLink(recipeId: "r1", recipeName: "Burger")
        link.read([burger, fries])
        XCTAssertNil(link.change)
        link.chosen = "r2"
        XCTAssertEqual(link.change, .string("r2"))
        link.chosen = ""
        XCTAssertEqual(link.change, .null, "No recipe, chosen on purpose")
        link.chosen = "r1"
        XCTAssertNil(link.change)
    }

    func testARecipeThatIsNoLongerOfferedIsKeptAndAnItemWithoutOneStaysWithout() {
        var link = RecipeLink(recipeId: "gone", recipeName: nil)
        link.read([fries])
        XCTAssertEqual(link.choices.map(\.id), ["gone", "r2"])
        XCTAssertEqual(link.chosen, "gone")
        XCTAssertNil(link.change)

        var none = RecipeLink(recipeId: nil, recipeName: nil)
        XCTAssertEqual(none.choices, [])
        none.read([burger])
        XCTAssertNil(none.change)
        none.chosen = "r1"
        XCTAssertEqual(none.change, .string("r1"))
    }
}

final class RecipeGapTests: XCTestCase {
    private func line(_ ingredient: Bool, _ amount: Bool) -> RecipeGap.Line { RecipeGap.Line(hasIngredient: ingredient, hasAmount: amount) }

    func testTheFirstThingThatIsMissingIsNamed() {
        XCTAssertEqual(RecipeGap.first(name: "  ", lines: [], rulesDone: false), .name)
        XCTAssertEqual(RecipeGap.first(name: "Burger", lines: [], rulesDone: true), .noIngredients)
        XCTAssertEqual(RecipeGap.first(name: "Burger", lines: [line(true, false), line(false, false)], rulesDone: true), .ingredient)
        XCTAssertEqual(RecipeGap.first(name: "Burger", lines: [line(true, true), line(true, false)], rulesDone: false), .amount)
        XCTAssertEqual(RecipeGap.first(name: "Burger", lines: [line(true, true)], rulesDone: false), .modifier)
        XCTAssertNil(RecipeGap.first(name: "Burger", lines: [line(true, true)], rulesDone: true))
    }
}

/// "Not sent", "may be saved" and "these tickets are old" are three different things.
final class UncertainAnswerTests: XCTestCase {
    func testWithoutANetworkOrAServerAChangeWasNotSent() async {
        for code in [URLError.Code.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed] {
            let delivery = Delivery()
            await Delivery.$current.withValue(delivery) { Delivery.failed(URLError(code)) }
            XCTAssertFalse(delivery.possible, "\(code)")
            XCTAssertTrue((delivery.error as? APIError)?.isUnreachable == true)
        }
    }

    func testOneTryThatMayHaveArrivedMakesTheOutcomeUnknown() async {
        for code in [URLError.Code.networkConnectionLost, .timedOut] {
            let delivery = Delivery()
            await Delivery.$current.withValue(delivery) {
                Delivery.failed(URLError(code))
                Delivery.failed(URLError(.notConnectedToInternet))
            }
            XCTAssertEqual(delivery.error as? UnansweredWrite, UnansweredWrite(), "\(code)")
        }
    }

    func testAReadThatFailsMeanwhileSaysNothingAboutTheChange() {
        let delivery = Delivery()
        Delivery.failed(URLError(.timedOut))
        XCTAssertFalse(delivery.possible)
    }

    func testAnOldBoardSaysWhy() {
        XCTAssertNil(KitchenWork.oldBoard(interrupted: false, streamOpen: true, refreshFailed: false))
        XCTAssertNil(KitchenWork.oldBoard(interrupted: false, streamOpen: false, refreshFailed: false), "a blip of a second is not mentioned")
        XCTAssertEqual(KitchenWork.oldBoard(interrupted: true, streamOpen: false, refreshFailed: false), .reconnecting)
        XCTAssertEqual(KitchenWork.oldBoard(interrupted: true, streamOpen: false, refreshFailed: true), .reconnecting)
        XCTAssertEqual(KitchenWork.oldBoard(interrupted: false, streamOpen: true, refreshFailed: true), .notRefreshed)
        XCTAssertEqual(KitchenWork.oldBoard(interrupted: true, streamOpen: true, refreshFailed: false), .notRefreshed, "connected, and the board still could not be read")
    }
}

final class AllergyWordsTests: XCTestCase {
    func testOnlyWordsOfTheTicketItselfAreEmphasised() {
        for text in ["PEANUT ALLERGY", "allergic to shellfish", "Alergia a nueces", "Alérgico al gluten", "NUT_ALLERGY", "PeanutAllergy", "2ALLERGY"] { XCTAssertTrue(KitchenWork.namesAllergy(text), text) }
        // A choice of the menu is not an allergy.
        for text in ["No peanuts", "Gluten-free bun", "Sin cebolla", ""] { XCTAssertFalse(KitchenWork.namesAllergy(text), text) }
    }

    func testANoteThatNamesACommonAllergenStandsOutAsAnAllergyDoes() {
        for note in ["No peanuts", "NO NUTS PLEASE", "sin maní", "Sin nueces", "no shellfish", "nada de mariscos", "gluten free", "celiac", "no sesame", "sin ajonjolí",
                     "No dairy", "without milk", "sin leche", "No egg", "sin huevo", "Allergic to soy", "ALERGIA AL HUEVO", "lactose intolerant", "Sin camarones"] {
            XCTAssertTrue(KitchenWork.warns(note: note), note)
        }
        // Asked for, not left out; or nothing to do with an allergen. Coconut and doughnut are not nuts.
        for note in ["Extra egg on top", "Milk on the side", "con leche", "No onions", "Sin cebolla", "Well done", "Table by the window", "No coconut", "doughnut to go", ""] {
            XCTAssertFalse(KitchenWork.warns(note: note), note)
        }
    }
}

final class RestaurantTimeTests: XCTestCase {
    private let english = Locale(identifier: "en_US")
    private func zone(_ name: String) throws -> TimeZone { try XCTUnwrap(TimeZone(identifier: name)) }

    func testTheZoneIsNamedOnlyWhenTheDeviceShowsAnotherTime() throws {
        let winter = Date(timeIntervalSince1970: 1_768_500_000) // January 2026
        let summer = Date(timeIntervalSince1970: 1_782_900_000) // July 2026
        let newYork = try zone("America/New_York")
        XCTAssertNil(Format.zoneNote(newYork, device: newYork, at: winter))
        XCTAssertNil(Format.zoneNote(newYork, device: try zone("America/Detroit"), at: winter), "another name for the same time")
        let note = try XCTUnwrap(Format.zoneNote(newYork, device: try zone("America/Chicago"), at: winter, locale: english))
        XCTAssertTrue(note.hasPrefix("Times are the restaurant’s: "), note)
        // Phoenix keeps no summer time: the same as Denver in winter, an hour apart in July.
        let denver = try zone("America/Denver"), phoenix = try zone("America/Phoenix")
        XCTAssertNil(Format.zoneNote(denver, device: phoenix, at: winter))
        XCTAssertNotNil(Format.zoneNote(denver, device: phoenix, at: summer))
    }
}

final class StockEffectWordsTests: XCTestCase {
    func testARestoreCountSaysWhatOnHandBecomes() {
        XCTAssertTrue(OwnerWords.recoveryCount(typed: "", restored: "2", unit: "kg").contains("the amount you type"))
        XCTAssertTrue(OwnerWords.recoveryCount(typed: "1.75", restored: "2", unit: "kg").hasPrefix("On hand becomes 1.750 kg."))
        XCTAssertTrue(OwnerWords.recoveryCount(typed: "1.75", restored: "2", unit: "kg").contains("2.000 kg"))
        XCTAssertTrue(OwnerWords.recoveryCount(typed: "two", restored: "2", unit: "kg").contains("Enter a number"))
    }

    func testAReversalSaysWhichWayTheStockGoes() {
        XCTAssertTrue(OwnerWords.reversal(of: "Received", quantity: "12", unit: "each").hasPrefix("On hand goes down by 12 each."))
        XCTAssertTrue(OwnerWords.reversal(of: "Waste", quantity: "-0.2", unit: "kg").hasPrefix("On hand goes up by 0.200 kg."))
        XCTAssertTrue(OwnerWords.reversal(of: "Waste", quantity: "-0.2", unit: "kg").contains("both stay in the history"))
        XCTAssertTrue(OwnerWords.reversal(of: "Count", quantity: "0", unit: "kg").hasPrefix("A new entry"))
    }
}

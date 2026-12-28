import XCTest
@testable import Relay

/// A page opens with the last answer it had, or with what the tapped row said, and never with what
/// another person or another restaurant left behind.
final class KeptAnswersTests: XCTestCase {
    @MainActor override func setUp() async throws { KeptAnswers.forget() }

    @MainActor func testAPageOpensWithItsLastAnswer() async {
        let first = Loader<String>("/menu")
        XCTAssertNil(first.value)
        await first.load { "Burger" }
        let again = Loader<String>("/menu", known: "row")
        XCTAssertEqual(again.value, "Burger")
        XCTAssertFalse(again.partial, "a whole answer, not only what the row said")
        XCTAssertNil(Loader<String>("/recipes").value)
        XCTAssertNil(Loader<Int>("/menu").value, "another kind of answer under the same name is not used")
    }

    @MainActor func testTheTappedRowIsShownUntilTheAnswerComes() async {
        let page = Loader<String>("/inventory/buns", known: "Buns")
        XCTAssertEqual(page.value, "Buns")
        XCTAssertTrue(page.partial)
        await page.load { "Buns, 10 on hand" }
        XCTAssertFalse(page.partial)
        XCTAssertEqual(page.value, "Buns, 10 on hand")
    }

    @MainActor func testNothingIsCarriedToTheNextPerson() async {
        let page = Loader<String>("/team")
        await page.load { "Olive" }
        KeptAnswers.forget()
        XCTAssertNil(Loader<String>("/team").value)
        // Asked for before the change of person and answered after it.
        await page.load {
            KeptAnswers.forget()
            return "Olive"
        }
        XCTAssertNil(Loader<String>("/team").value)
    }

    @MainActor func testAFilteredListAndARefusalAreNotKept() async {
        let list = Loader<String>("/orders")
        await list.load(keep: false) { "ready only" }
        XCTAssertNil(Loader<String>("/orders").value)
        await list.load { "all" }
        XCTAssertEqual(Loader<String>("/orders").value, "all")
        await list.load { throw APIError.server(status: 403, code: "FORBIDDEN", message: "No", reasons: [], retryAfterSeconds: nil) }
        XCTAssertNil(list.value)
        XCTAssertNil(Loader<String>("/orders").value)
    }

    @MainActor func testAnOldAnswerIsNotShown() {
        KeptAnswers.keep("old", as: "/today", askedIn: KeptAnswers.turn, at: .now - KeptAnswers.lifetime - .seconds(1))
        XCTAssertNil(Loader<String>("/today").value)
    }

    @MainActor func testTheNewestAnswerWinsWhateverComesLast() async {
        let page = Loader<String>("/board")
        let slow = expectation(description: "the first request was sent")
        var release: CheckedContinuation<Void, Never>?
        let first = Task { @MainActor in
            await page.load {
                await withCheckedContinuation { release = $0; slow.fulfill() }
                return "before the action"
            }
        }
        await fulfillment(of: [slow], timeout: 5)
        await page.load { "after the action" }
        release?.resume()
        await first.value
        XCTAssertEqual(page.value, "after the action")
        XCTAssertEqual(Loader<String>("/board").value, "after the action")
    }

    func testThePracticeKitchenHasAName() {
        XCTAssertEqual(PracticeKitchen.shown("Harbor"), "Harbor")
        for name in ["Demo restaurant", "Sample kitchen", "Simulated POS", "Sample orders"] {
            XCTAssertNil(PracticeKitchen.shown(name).range(of: "demo|sample|simulat", options: [.regularExpression, .caseInsensitive]), name)
        }
    }

    func testASentenceOfTheServerSaysWhatAPersonNeeds() {
        XCTAssertEqual(PracticeKitchen.sentence("The POS could not be reached: Simulated POS is unreachable: fetch failed"), "The POS could not be reached.")
        XCTAssertEqual(PracticeKitchen.sentence("The Simulated POS is not running: Simulated POS could not create a merchant (503)."),
                       String(localized: "The POS could not be reached. Try again."))
        XCTAssertEqual(PracticeKitchen.sentence("El punto de venta simulado no está encendido: 503"), String(localized: "The POS could not be reached. Try again."))
        XCTAssertEqual(PracticeKitchen.sentence("Burger buns is over-committed: reserved demand exceeds on-hand by 4.000000."),
                       String(localized: "Open orders need \("4") more \("Burger buns") than you have."))
        XCTAssertEqual(PracticeKitchen.sentence("Ground beef on-hand is below zero (-2.000000). Count or receive stock."),
                       "Ground beef on-hand is below zero (-2). Count or receive stock.")
        for same in ["That PIN is not right.", "Order 12: no onions", "Version 1.2 of the menu"] { XCTAssertEqual(PracticeKitchen.sentence(same), same) }
    }
}

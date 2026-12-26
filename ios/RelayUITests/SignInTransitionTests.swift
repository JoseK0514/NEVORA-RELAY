import XCTest

/// Signing in: the keyboard is gone before Today comes in, and nothing on Today moves afterwards.
final class SignInTransitionTests: RelayUITestCase {
    func testTodayComesInOnceAndStaysPut() {
        launch(reset: true)
        waitForFirstScreen()
        type(Fixtures.ownerEmail, into: "signin-email")
        type(Fixtures.password, into: "signin-password")
        tap("signin-submit")
        let row = waitFor(element("today-completed"), "Today", timeout: 60)
        XCTAssertFalse(app.keyboards.firstMatch.exists, "The keyboard is closed before Today appears")
        XCTAssertFalse(element("signin-submit").exists, "The sign-in screen is gone")
        XCTAssertTrue(app.tabBars.buttons["Today"].isSelected)
        awaitPasswordPrompt()
        let place = row.frame
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(row.frame.minY, place.minY, accuracy: 1, "Today does not move after it has appeared")
        capture("signin-today")
    }
}

import XCTest

/// The app must start and say something true whether or not a server is reachable.
final class SmokeTests: XCTestCase {
    func testLaunchShowsSignInOrConnectionState() {
        let app = XCUIApplication()
        app.launchEnvironment["RELAY_UI_TESTING"] = "1"
        app.launchEnvironment["RELAY_UI_RESET"] = "1"
        app.launch()
        let signIn = app.buttons["signin-submit"]
        let retry = app.buttons["retry-connection"]
        let appeared = signIn.waitForExistence(timeout: 30) || retry.waitForExistence(timeout: 5)
        XCTAssertTrue(appeared, "Expected the sign-in screen or the can’t-reach-server screen")
    }
}

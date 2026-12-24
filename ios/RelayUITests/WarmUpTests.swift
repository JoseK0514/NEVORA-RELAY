import XCTest

/// Run once per simulator before anything else. The first launch on a simulator that has just
/// started can take minutes (the runner is installed, the app is launched cold, the system is
/// still settling). Paying that here keeps it out of the two-device scenario, where both
/// simulators run at once and each device waits for the other.
final class WarmUpTests: RelayUITestCase {
    func testAppStartsAndReachesTheServer() {
        launch(reset: true)
        waitForFirstScreen(timeout: 600)
        XCTAssertTrue(element("environment-badge").waitForExistence(timeout: 30), "The app shows which environment it is connected to")
    }
}

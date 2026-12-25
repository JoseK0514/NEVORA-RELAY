import XCTest

/// Someone with no restaurant tries the demo: it opens with work on the board, a sample order
/// arrives when asked for, starting over gives a fresh one, and setting up a real restaurant from
/// there leaves the demo apart from it.
final class DemoRestaurantTests: RelayUITestCase {
    func testTheDemoRestaurantOpensReadyAndStaysApart() throws {
        let stamp = Int(Date().timeIntervalSince1970)
        let email = "demo\(stamp)@fresh.example.test"
        let password = "fresh-kitchen-2026"
        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        tap("go-signup", opening: "signup-name")
        type("Dana Demo", into: "signup-name")
        type(email, into: "signup-email")
        type(password, into: "signup-password")
        tap("signup-submit")
        tap("recovery-saved", timeout: 60)

        tap("open-demo", timeout: 60)
        waitFor(element("demo-send"), "the demo restaurant's Today screen", timeout: 60)
        capture("demo-01-today")
        XCTAssertFalse(element("overview-setup").exists, "The demo is ready; it must not ask to be set up")
        XCTAssertFalse(element("today-pos").exists, "The demo has no POS to look at")

        openTab("Kitchen")
        waitFor(element("ticket-101"), "the first sample ticket", timeout: 60)
        capture("demo-02-kitchen")
        tap("demo-send-kitchen")
        reveal("ticket-103", "the sample order just sent", timeout: 60)
        capture("demo-03-order-sent")

        openTab("Setup")
        let api = try OwnerAPI(email: email, password: password)
        let first = api.locationId
        tap("demo-start-over")
        confirmDialog("Start over")
        waitUntil("a fresh demo restaurant replaces the first", timeout: 60) {
            guard let now = try? OwnerAPI(email: email, password: password).locationId else { return false }
            return now != first
        }

        // A real restaurant is set up apart from the demo, and becomes the one shown.
        openTab("Setup")
        reveal("demo-create-own", "Set up your own restaurant", timeout: 60)
        tap("demo-create-own")
        type("Real Fork \(stamp)", into: "business-name", timeout: 40)
        type("Main kitchen", into: "location-name")
        tap("create-restaurant")
        tap("overview-setup", timeout: 60)
        waitFor(element("setup-progress"), "the real restaurant's own setup checklist", timeout: 30)
        XCTAssertFalse(element("demo-send").exists, "Sample orders are offered only in the demo restaurant")
        capture("demo-04-real-restaurant")
    }
}

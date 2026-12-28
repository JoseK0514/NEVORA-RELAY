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

extension SignInTransitionTests {
    /// Build 3 lost the first tap on every link of the sign-in form, with and without the keyboard.
    func testEverySignInLinkOpensOnTheFirstTap() {
        launch(reset: true)
        waitForFirstScreen()
        let links = [("go-pair", "pair-code"), ("go-invitation", "invite-code"), ("go-signup", "signup-name"), ("go-forgot-password", "go-recovery-code")]
        for typing in [false, true] {
            for (link, opens) in links {
                if typing {
                    scroll(to: element("signin-email"), "Email", direction: .down)
                    element("signin-email").tap()
                    waitUntil("the cursor is in the email field", timeout: 6) { self.hasCursor("signin-email") }
                }
                let row = element(link)
                scroll(to: row, link)
                row.tap()
                XCTAssertTrue(element(opens).waitForExistence(timeout: 8), "\(link) opens \(opens) on the first tap, typing: \(typing)")
                XCTAssertFalse(element(link).isHittable, "\(link) left the sign-in form")
                goBack()
                waitFor(element("signin-submit"), "the sign-in form")
            }
        }
    }

    func testTapOutsideSignInFieldsDismissesKeyboardWithoutStealingFocus() {
        launch(reset: true)
        waitForFirstScreen()
        let email = element("signin-email")
        let password = element("signin-password")
        type(Fixtures.ownerEmail, into: "signin-email")
        // The gutter beside a field is outside its editing area, even on a scrolled form.
        func dismiss(at field: XCUIElement) {
            XCTAssertEqual(field.value(forKey: "hasKeyboardFocus") as? Bool, true)
            let edge = app.coordinate(withNormalizedOffset: .zero)
            edge.withOffset(CGVector(dx: 6, dy: field.frame.midY)).tap()
            waitUntil("tapping the gutter closes the keyboard", timeout: 4) {
                field.value(forKey: "hasKeyboardFocus") as? Bool != true && !self.app.keyboards.firstMatch.exists
            }
        }
        dismiss(at: email)
        email.tap()
        password.tap()
        XCTAssertTrue(hasCursor("signin-password"), "Switching fields must not dismiss the keyboard")
        type("sample", into: "signin-password")
        dismiss(at: password)
        XCTAssertEqual(email.value as? String, Fixtures.ownerEmail)
        XCTAssertEqual((password.value as? String)?.count, 6)
        password.tap()
        tap("signin-keyboard-done")
        XCTAssertFalse(hasCursor("signin-password"))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    func testTodayDetailsAndSwipeFromKitchenKeepTheReadingPosition() throws {
        launch(reset: true, throughProxy: true)
        waitForFirstScreen()
        signIn()
        waitFor(element("today-completed"), "Today", timeout: 60)
        openTab("Inventory")
        let recipes = waitFor(element("inventory-recipes"), "Inventory")
        let recipesY = recipes.frame.minY
        capture("motion-inventory")
        XCTAssertEqual(recipes.frame.minY, recipesY, accuracy: 2, "Inventory keeps its first layout")
        openTab("Today")
        for (id, title) in [("today-completed", "Orders completed"), ("today-average", "Time per order"),
                            ("today-late", "Late orders"), ("today-remakes", "Remakes today"),
                            ("today-low", "Running low"), ("today-wasted", "Wasted today")] {
            let row = element(id)
            scroll(to: row, title)
            let position = row.frame.minY
            // The current snapshot must be readable even before the detail request returns.
            if id == "today-remakes" {
                try Faults.set(.hold, "GET .*/today$")
                addTeardownBlock { try Faults.clear() }
            }
            tap(id)
            waitFor(app.navigationBars[title], title)
            let firstRow = waitFor(app.collectionViews.cells.firstMatch, "the first row of \(title)")
            let firstRowY = firstRow.frame.minY
            if id == "today-remakes" {
                XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Loading…")).firstMatch.exists)
                try Faults.clear()
            }
            capture("motion-\(id)")
            XCTAssertEqual(firstRow.frame.minY, firstRowY, accuracy: 2, "\(title) stays in place on refresh")
            goBack()
            waitFor(row, "the number on Today")
            XCTAssertEqual(row.frame.minY, position, accuracy: 2, "Return to \(title) in place")
        }
        let stations = element("today-right-now")
        scroll(to: stations, "Right now, station by station")
        let position = stations.frame.minY
        tap("today-right-now", opening: "tile-cooking")
        let firstY = element("tile-cooking").frame.minY
        for tile in ["tile-ready", "tile-cooking", "tile-held"] { expectTarget(tile, row: true) }
        capture("motion-stations")
        XCTAssertEqual(element("tile-cooking").frame.minY, firstY, accuracy: 2)
        tap("tile-cooking")
        waitFor(app.navigationBars["Kitchen"], "Kitchen")
        capture("motion-kitchen")
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.002, dy: 0.45))
        edge.press(forDuration: 0.08, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.45)))
        waitFor(stations, "one back swipe returns to Today", timeout: 6)
        XCTAssertTrue(app.tabBars.buttons["Today"].isSelected)
        XCTAssertEqual(stations.frame.minY, position, accuracy: 2)
        capture("motion-back")
    }
}

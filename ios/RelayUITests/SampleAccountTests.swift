import XCTest

final class SampleAccountTests: RelayUITestCase {
    @discardableResult
    private func owners(_ arguments: [String] = [], withLunch: Bool = false) throws -> OwnerFixtures {
        try assertDevelopmentServer()
        let fixtures = try OwnerFixtures()
        if withLunch {
            try fixtures.seedLunch()
            waitUntil("Both orders reached the pass", timeout: 15) {
                (try? fixtures.lunch.get("/board")["orders"] as? [OwnerFixtures.Row])?.count == 2
            }
        }
        try fixtures.configure(app)
        launch(reset: true, extraArguments: ["-relay-samples"] + arguments)
        XCTAssertTrue(element("sample-picker").waitForExistence(timeout: 8))
        return fixtures
    }

    private func selectAccount(_ name: String) {
        element("sample-picker").tap()
        let choice = waitFor(element("sample-\(name)"), name, timeout: 4)
        XCTAssertTrue(choice.isHittable)
        choice.tap()
        let open = waitFor(element("signin-submit"), "Sign in to the selected kitchen", timeout: 4)
        XCTAssertTrue(element("sample-filled").waitForExistence(timeout: 4))
        if name == "orders" { capture("sample-selected") }
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        open.tap()
    }

    func testNewOwnerUsesRealSetupAndSignOut() throws {
        try owners()
        selectAccount("empty")
        waitFor(element("business-name"), "New owner's restaurant setup", timeout: 5)
        XCTAssertTrue(element("location-name").exists)
        XCTAssertTrue(element("create-restaurant").exists)
        XCTAssertTrue(element("open-demo").exists)
        XCTAssertFalse(element("sample-exit").exists)
        XCTAssertFalse(app.navigationBars.buttons["Sign out"].exists)
        capture("sample-first-setup")
        tap("my-account", opening: "account-name")
        XCTAssertFalse(element("sign-out").exists)
        goBack()
        signOutBeforeSetup()
    }

    /// Before a location exists, Set up itself has the standard sign-out row.
    private func signOutBeforeSetup() {
        let leave = app.buttons["Sign out"].firstMatch
        scroll(to: leave, "Sign out on Set up")
        press(leave)
        waitFor(element("sample-picker"), "Signed out", timeout: 8)
    }

    private func signOut() {
        tap("my-account", opening: "account-name")
        XCTAssertTrue(element("account-name").exists)
        XCTAssertTrue(element("my-password").exists)
        capture("sample-account")
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        confirmDialog("Sign out")
        waitFor(element("sample-picker"), "Signed out", timeout: 8)
    }

    func testBothKitchensAndManualSignIn() throws {
        let fixtures = try owners(withLunch: true)
        let api = fixtures.lunch
        XCTAssertTrue(element("signin-submit").isHittable)
        XCTAssertTrue(element("sample-password").exists)
        XCTAssertTrue(element("go-forgot-password").exists)
        XCTAssertTrue(element("go-code").exists)
        capture("sample-entry")
        element("signin-submit").tap()
        waitFor(element("sample-empty"), "Empty choice", timeout: 4)
        XCTAssertTrue(element("sample-orders").isHittable)
        XCTAssertTrue(element("sample-email").isHittable)
        capture("sample-choices")
        tap("sample-cancel")
        XCTAssertFalse(element("sample-filled").exists)
        selectAccount("empty")
        waitFor(element("business-name"), "New restaurant", timeout: 5)
        XCTAssertFalse(element("today-completed").exists)
        signOutBeforeSetup()
        selectAccount("orders")
        let total = waitFor(element("today-completed"), "Today", timeout: 5)
        XCTAssertEqual(total.value as? String, "2")
        XCTAssertTrue(element("today-average").exists)
        XCTAssertTrue(element("today-late").exists)
        XCTAssertFalse(element("sample-total").exists)
        XCTAssertFalse(element("sample-exit").exists)
        XCTAssertFalse(app.navigationBars.buttons["Sign out"].exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        capture("sample-orders-today")
        openTab("Kitchen")
        waitFor(element("ticket-101"), "first order")
        XCTAssertTrue(element("ticket-102").exists)
        XCTAssertFalse(element("ticket-103").exists)
        XCTAssertTrue(element("kitchen-now").exists)
        capture("sample-board")
        try fixtures.step(api, "kitchen.startTask")
        XCTAssertThrowsError(try fixtures.step(api, "kitchen.startTask"))
        try fixtures.step(api, "kitchen.readyTask")
        let handoff = element("handoff-101")
        waitUntil("Order 101 is ready", timeout: 5) { handoff.exists && handoff.isEnabled }
        tap("handoff-101")
        waitUntil("Order 101 has left the pass", timeout: 5) { !handoff.exists }
        openTab("Inventory")
        waitFor(element("ingredient-Burger buns"), "Burger buns")
        XCTAssertTrue(element("ingredient-Soda cans").exists)
        XCTAssertEqual((try api.get("/inventory")["ingredients"] as? [OwnerFixtures.Row])?.count, 3)
        XCTAssertEqual((try api.get("/recipes")["recipes"] as? [OwnerFixtures.Row])?.count, 2)
        XCTAssertEqual(Decimal(string: try api.stock("Burger buns").onHand), 7)
        tap("ingredient-Burger buns", opening: "stock-on-hand")
        XCTAssertTrue(element("stock-on-hand").label.contains("7"))
        capture("sample-stock")
        openTab("Setup")
        for row in ["more-menu", "more-team", "more-settings", "my-account", "more-more"] {
            XCTAssertTrue(element(row).exists, row)
        }
        XCTAssertFalse(element("sample-exit").exists)
        XCTAssertFalse(element("sign-out").exists)
        capture("sample-setup")
        tap("my-account")
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        let question = app.staticTexts["Sign out of Relay on this device?"].firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 5))
        capture("sample-confirm")
        if app.buttons["Cancel"].firstMatch.exists {
            confirmDialog("Cancel")
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.15)).tap()
        }
        XCTAssertTrue(question.waitForNonExistence(timeout: 5))
        XCTAssertTrue(element("sign-out").exists)
        goBack()
        signOut()
        selectAccount("empty")
        waitFor(element("business-name"), "Still a new owner", timeout: 5)
        XCTAssertFalse(element("today-completed").exists)
        signOutBeforeSetup()
        tap("sample-picker")
        tap("sample-email")
        XCTAssertTrue(element("signin-email").waitForExistence(timeout: 5))
        XCTAssertTrue(element("signin-password").exists)
        XCTAssertFalse(element("sample-filled").exists)
        tap("sample-back")
        XCTAssertTrue(element("sample-orders").waitForExistence(timeout: 5))
        tap("sample-empty")
        XCTAssertTrue(element("sample-picker").waitForExistence(timeout: 5))
        XCTAssertTrue(element("sample-filled").exists)
    }

    func testSpanishLargeTextCanChooseWithoutKeyboard() throws {
        try owners(["-AppleLanguages", "(es)", "-AppleLocale", "es_PR", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"], withLunch: true)
        tap("sample-picker")
        let empty = waitFor(element("sample-empty"), "Cocina vacía")
        XCTAssertTrue(empty.label.contains("Cocina vacía"), empty.label)
        XCTAssertGreaterThanOrEqual(empty.frame.height, 44)
        capture("sample-spanish")
        scroll(to: element("sample-orders"), "Cocina con órdenes")
        tap("sample-orders")
        tap("signin-submit")
        XCTAssertEqual(waitFor(element("today-completed"), "Hoy").value as? String, "2")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    func testFirstDishCanBeSentFromEmpty() throws {
        let fixtures = try owners()
        selectAccount("empty")
        type("Fresh Fork", into: "business-name", timeout: 5)
        type("Main kitchen", into: "location-name")
        tap("create-restaurant", opening: "overview-setup")
        XCTAssertEqual(element("today-completed").value as? String, "0")
        capture("sample-empty-today")
        let api = try OwnerAPI(email: fixtures.empty, password: fixtures.password)
        openTab("Inventory")
        waitFor(element("add-first-ingredient"), "Add the first ingredient")
        XCTAssertFalse(element("ingredient-Burger buns").exists)
        tap("add-first-ingredient")
        type("Bread", into: "ingredient-name")
        type("1", into: "ingredient-opening")
        tap("sheet-confirm")
        waitFor(element("ingredient-Bread"), "Bread", timeout: 5)
        XCTAssertEqual(Decimal(string: try api.stock("Bread").onHand), 1)
        for invalid in ["  ", "bread"] {
            XCTAssertThrowsError(try api.command("inventory.createIngredient", ["name": invalid, "baseUnit": "each"])) { error in
                XCTAssertTrue([409, 422].contains((error as? HTTPFailure)?.status ?? 0))
            }
        }
        XCTAssertThrowsError(try api.command("config.publishRecipe", [
            "name": "Toast", "components": [["ingredientId": UUID().uuidString.lowercased(), "quantity": "1", "unit": "each"]],
        ]))
        let (station, items) = try fixtures.connect(api)
        openTab("Setup")
        tap("more-menu")
        reveal("menu-all-recipes", "All recipes")
        tap("menu-all-recipes")
        tap("add-recipe", opening: "recipe-name")
        type("Toast", into: "recipe-name")
        XCTAssertFalse(app.buttons.matching(identifier: "sheet-confirm").firstMatch.isEnabled)
        choose("Bread", in: "component-ingredient")
        XCTAssertFalse(element("component-new").exists)
        type("1", into: "component-amount")
        XCTAssertTrue(app.buttons["Publish"].firstMatch.isEnabled)
        app.buttons["Publish"].firstMatch.tap()
        waitFor(element("recipe-Toast"), "Toast")
        let recipes = try XCTUnwrap(api.get("/recipes")["recipes"] as? [OwnerFixtures.Row])
        let recipe = try XCTUnwrap(recipes.first?["id"] as? String)
        try api.command("config.mapMenuItem", ["menuItemId": try XCTUnwrap(items["Chef special"]), "recipeId": recipe, "stationIds": [station]])
        openTab("Kitchen")
        _ = try api.posSendTicket(ticket: "101", table: "1", items: [["catalogId": "itm_special", "qty": "1"]])
        waitFor(element("ticket-101"), "First ticket")
        try fixtures.step(api, "kitchen.startTask")
        XCTAssertEqual(try api.task(orderReference: "101", station: "Grill")["state"] as? String, "preparing")
        openTab("Inventory")
        tap("ingredient-Bread", opening: "stock-on-hand")
        XCTAssertTrue(element("stock-on-hand").label.contains("0"))
        XCTAssertEqual(Decimal(string: try api.stock("Bread").onHand), 0)
        // A real kitchen keeps the second ticket and warns about the shortfall.
        _ = try api.posSendTicket(ticket: "102", table: "2", items: [["catalogId": "itm_special", "qty": "1"]])
        func shortfall() throws -> Bool {
            let rows = try XCTUnwrap(api.get("/exceptions?status=open")["exceptions"] as? [OwnerFixtures.Row])
            return rows.contains { $0["type"] as? String == "NEGATIVE_STOCK" }
        }
        waitUntil("Shortfall reported", timeout: 10) { (try? shortfall()) == true }
        XCTAssertEqual(Decimal(string: try api.stock("Bread").onHand), 0)
        tap("action-receive")
        type("2", into: "quantity-field")
        tap("sheet-confirm")
        waitUntil("Received stock clears shortfall", timeout: 10) { (try? shortfall()) == false }
        XCTAssertEqual(Decimal(string: try api.stock("Bread").onHand), 2)
    }

    func testManualSessionStillRestoresInsteadOfShowingSamples() throws {
        try owners()
        waitForFirstScreen("sample-picker", "Choose an account")
        tap("sample-picker")
        tap("sample-email")
        signIn()
        waitFor(element("today-completed"), "Signed-in Today")
        XCTAssertFalse(element("sample-total").exists)
        app.terminate()
        launch(reset: false, extraArguments: ["-relay-samples"])
        waitFor(element("today-completed"), "Restored Today")
        XCTAssertFalse(element("sample-picker").exists)
        openTab("Setup")
        tap("my-account")
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        confirmDialog("Sign out")
        XCTAssertTrue(element("sample-picker").waitForExistence(timeout: 8))
    }
}

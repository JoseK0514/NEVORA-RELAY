import XCTest

/// Local integration fixtures only. Each test owns two new identities. Never sign up
/// or send orders against a hosted service, including the private Acceptance server.
struct OwnerFixtures {
    typealias Row = [String: Any]
    let empty: String
    let orders: String
    let password = UUID().uuidString
    let base = TestEnvironment.apiBase + "/api/v1"
    let lunch: OwnerAPI

    init() throws {
        let url = URL(string: TestEnvironment.apiBase)
        guard url?.host == "127.0.0.1", url?.scheme == "http" else { throw URLError(.unsupportedURL) }
        let key = UUID().uuidString.lowercased()
        empty = "empty.\(key)@relay.example.test"
        orders = "lunch.\(key)@relay.example.test"
        for email in [empty, orders] {
            let signup = try XCTUnwrap(HTTP.send("POST", base + "/auth/signup", body: [
                "email": email, "password": password, "displayName": "Alex Rivera",
            ]) as? Row)
            let token = try XCTUnwrap(signup["token"] as? String)
            if email == orders {
                _ = try HTTP.send("POST", base + "/businesses", token: token, body: [
                    "businessName": "Sol Café", "locationName": "Main kitchen",
                    "timezone": "America/Puerto_Rico", "serviceDayCutoff": "04:00",
                ])
            }
            _ = try HTTP.send("POST", base + "/auth/signout", token: token, body: Row())
        }
        lunch = try OwnerAPI(email: orders, password: password)
    }

    func configure(_ app: XCUIApplication) throws {
        let accounts = ["empty": ["email": empty, "password": password], "orders": ["email": orders, "password": password]]
        app.launchEnvironment["RELAY_TEST_OWNERS"] = String(decoding: try JSONSerialization.data(withJSONObject: accounts), as: UTF8.self)
    }

    func connect(_ api: OwnerAPI) throws -> (station: String, items: [String: String]) {
        let connection = try result(api, "pos.connect", ["provider": "simulated"])
        let id = try XCTUnwrap(connection["connectionId"] as? String)
        let location = try XCTUnwrap((connection["locations"] as? [Row])?.first?["externalLocationId"] as? String)
        try api.command("pos.mapLocation", ["connectionId": id, "externalLocationId": location])
        try api.command("pos.importMenu", ["connectionId": id])
        let station = try XCTUnwrap(result(api, "config.createStation", ["label": "Grill"])["stationId"] as? String)
        var items = [String: String]()
        for item in try XCTUnwrap(api.get("/menu")["items"] as? [Row]) {
            items[try XCTUnwrap(item["name"] as? String)] = try XCTUnwrap(item["id"] as? String)
        }
        return (station, items)
    }

    private func result(_ api: OwnerAPI, _ type: String, _ payload: Row) throws -> Row {
        try XCTUnwrap(api.command(type, payload)["result"] as? Row)
    }

    func seedLunch() throws {
        let (station, items) = try connect(lunch)
        var ids = [String]()
        for (name, amount) in [("Burger buns", "8"), ("Burger patties", "8"), ("Soda cans", "6")] {
            let ingredient = try result(lunch, "inventory.createIngredient", [
                "name": name, "baseUnit": "each", "openingQuantity": amount, "openingUnit": "each",
            ])
            ids.append(try XCTUnwrap(ingredient["ingredientId"] as? String))
        }
        for (name, ingredients) in [("Burger", [ids[0], ids[1]]), ("Soda", [ids[2]])] {
            let recipe = try result(lunch, "config.publishRecipe", [
                "name": name, "components": ingredients.map { ["ingredientId": $0, "quantity": "1", "unit": "each"] },
            ])
            try lunch.command("config.mapMenuItem", ["menuItemId": try XCTUnwrap(items[name]),
                "stationIds": [station], "recipeId": try XCTUnwrap(recipe["recipeId"] as? String)])
        }
        _ = try lunch.posSendTicket(ticket: "101", table: "1", items: [["catalogId": "itm_burger", "qty": "1"]])
        _ = try lunch.posSendTicket(ticket: "102", table: "2", items: [["catalogId": "itm_soda", "qty": "1"]])
    }

    /// The owner's real Kitchen is the pass. The station starts and readies food.
    func step(_ api: OwnerAPI, _ type: String) throws {
        let order = try XCTUnwrap((api.get("/board")["orders"] as? [Row])?.first { $0["displayReference"] as? String == "101" })
        let portion = try XCTUnwrap((order["portions"] as? [Row])?.first)
        let task = try XCTUnwrap((portion["tasks"] as? [Row])?.first)
        try api.command(type, ["taskId": try XCTUnwrap(task["id"] as? String), "expectedOrderVersion": try XCTUnwrap(order["version"] as? Int),
            "expectedRunVersion": try XCTUnwrap((order["run"] as? Row)?["version"] as? Int), "expectedAttemptVersion": try XCTUnwrap(portion["version"] as? Int)])
    }
}

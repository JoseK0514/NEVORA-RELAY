import Foundation
import XCTest
@testable import Relay

/// The app's models must read exactly what the server sends. These fixtures are recorded from the
/// running API, so a contract change that the app cannot read fails here before it reaches a device.
final class ContractTests: XCTestCase {
    func testHostedTrialUsesPrivateAccounts() throws {
        let data = try Fixture.data("meta")
        XCTAssertTrue(try JSONDecoder().decode(ServerMeta.self, from: data).allowsSignUp)
        let trial = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\"test\"", with: "\"acceptance\"")
        XCTAssertFalse(try JSONDecoder().decode(ServerMeta.self, from: Data(trial.utf8)).allowsSignUp)
    }

    func testSessionAndAccessResponses() throws {
        let owner = try Fixture.decode(SessionOverview.self, "session-owner")
        XCTAssertEqual(owner.businesses.first?.role, "owner")
        XCTAssertTrue(owner.businesses.first?.locations.first?.permissions.contains("kitchen.handoff") ?? false)
        XCTAssertNil(owner.device)
        XCTAssertEqual(owner.businesses.first?.demo, false, "The server says whether a restaurant is the demo")
        XCTAssertEqual(owner.businesses.first?.isDemo, false)

        let station = try Fixture.decode(SessionOverview.self, "session-station")
        XCTAssertEqual(station.sessionKind, "pin")
        XCTAssertEqual(station.device?.mode, "station")
        XCTAssertEqual(station.businesses.first?.locations.first?.permissions, ["kitchen.work"])
        XCTAssertEqual(station.idleLockSeconds, 900)

        let expediter = try Fixture.decode(SessionOverview.self, "session-expediter")
        XCTAssertEqual(expediter.device?.mode, "expediter")

        XCTAssertNotNil(owner.user.recoveryCodeCreatedAt)
        XCTAssertEqual(owner.user.recoveryCodeSaved, false, "A code nobody confirmed is not called saved")
        XCTAssertNil(station.user.recoveryCodeCreatedAt, "A shared device says nothing about its person's account")
        XCTAssertEqual(try Fixture.decode(RecoveryCode.self, "recovery-code").recoveryCode, "ABCD-EFGH-JKLM-NPQR")

        _ = try Fixture.decode(TokenResponse.self, "signin")
        _ = try Fixture.decode(ServerMeta.self, "meta")
        let device = try Fixture.decode(DeviceContext.self, "device-context")
        XCTAssertFalse(device.staff.isEmpty)
    }

    func testScreensAreToldWhetherActingTakesAPinAndWhatCanBeTakenBack() throws {
        XCTAssertEqual(try Fixture.decode(SessionOverview.self, "session-station").pinRequired, false)
        XCTAssertEqual(try Fixture.decode(SessionOverview.self, "session-owner").pinRequired, false, "never for a password sign-in")
        let board = try Fixture.decode(Board.self, "board-station")
        XCTAssertEqual(board.pinRequired, false)
        // Nil must mean "not offered", never "sent under another name".
        for name in ["board-station", "board-expediter", "board-owner"] {
            let json = try JSONSerialization.jsonObject(with: Fixture.data(name)) as? [String: Any]
            let orders = json?["orders"] as? [[String: Any]] ?? []
            let runs = orders.compactMap { $0["run"] as? [String: Any] }
            XCTAssertFalse(runs.isEmpty, name)
            XCTAssertTrue(runs.allSatisfy { $0.keys.contains("undoHandoffUntil") }, name)
            let tasks = orders.flatMap { $0["portions"] as? [[String: Any]] ?? [] }.flatMap { $0["tasks"] as? [[String: Any]] ?? [] }
            XCTAssertFalse(tasks.isEmpty, name)
            XCTAssertTrue(tasks.allSatisfy { $0.keys.contains("undoReadyUntil") }, name)
        }
    }

    func testBoardSnapshots() throws {
        let held = try Fixture.decode(Board.self, "board-held")
        let heldOrder = try XCTUnwrap(held.orders.first { $0.displayReference == "0042" })
        XCTAssertEqual(heldOrder.readiness, "held")
        XCTAssertFalse(heldOrder.heldLines.isEmpty)
        XCTAssertTrue(heldOrder.portions.isEmpty)

        let station = try Fixture.decode(Board.self, "board-station")
        XCTAssertFalse(station.wholeKitchen)
        XCTAssertNotNil(StreamCursor(station.cursor))

        let expediter = try Fixture.decode(Board.self, "board-expediter")
        XCTAssertTrue(expediter.wholeKitchen)
        let order = try XCTUnwrap(expediter.orders.first { $0.displayReference == "0042" })
        XCTAssertEqual(order.readiness, "blocked")
        XCTAssertFalse(order.blockedReasons.isEmpty)
        XCTAssertTrue(order.portions.allSatisfy { !$0.tasks.isEmpty })

        _ = try Fixture.decode(Board.self, "board-owner")
    }

    func testCommandReceipts() throws {
        let start = try Fixture.decode(CommandReceipt.self, "command-start")
        XCTAssertEqual(start.type, "kitchen.startTask")
        XCTAssertEqual(start.status, "APPLIED")
        XCTAssertFalse(start.replayed)

        let handoff = try Fixture.decode(CommandReceipt.self, "command-handoff")
        XCTAssertEqual(handoff.type, "kitchen.handoff")

        let enrollment = try Fixture.decode(CommandReceipt.self, "command-enrollment")
        XCTAssertNotNil(enrollment.shownOnceCode)
        let invite = try Fixture.decode(CommandReceipt.self, "command-invite")
        XCTAssertNotNil(invite.shownOnceCode)

        _ = try Fixture.decode(CommandReceipt.self, "command-spoilage")
        _ = try Fixture.decode(CommandReceipt.self, "command-count-finalize")
    }

    func testOrdersAndTimeline() throws {
        let list = try Fixture.decode(OrderList.self, "orders")
        XCTAssertFalse(list.orders.isEmpty)

        let detail = try Fixture.decode(OrderDetail.self, "order-0042")
        XCTAssertEqual(detail.order.displayReference, "0042")
        XCTAssertFalse(detail.timeline.isEmpty)
        XCTAssertTrue(detail.runs.allSatisfy { $0.canClose == false && $0.closedOutcome == nil }, "handed off in time: nothing to close")
        let attempts = detail.runs.flatMap(\.attempts)
        XCTAssertFalse(attempts.isEmpty)
        // A started portion links to the stock it used and to who started it.
        let consumed = try XCTUnwrap(attempts.first { $0.consumed })
        XCTAssertFalse(consumed.movements.isEmpty)
        XCTAssertNotNil(consumed.movements.first?.actor)

        _ = try Fixture.decode(OrderDetail.self, "order-0043")
        _ = try Fixture.decode(OrderDetail.self, "order-0044")
    }

    func testInventoryKeepsExactDecimals() throws {
        let inventory = try Fixture.decode(InventoryList.self, "inventory")
        let beef = try XCTUnwrap(inventory.ingredients.first { $0.name == "Ground beef" })
        XCTAssertEqual(beef.baseUnit, "kg")
        // Quantities stay strings end to end; converting them is exact.
        let onHand = try XCTUnwrap(Quantity.decimal(beef.onHand))
        let reserved = try XCTUnwrap(Quantity.decimal(beef.reserved))
        let available = try XCTUnwrap(Quantity.decimal(beef.available))
        XCTAssertEqual(onHand - reserved, available)

        let detail = try Fixture.decode(IngredientDetail.self, "ingredient-beef")
        XCTAssertFalse(detail.movements.isEmpty)
        _ = try Fixture.decode(IngredientDetail.self, "ingredient-buns")
    }

    func testConfigurationResponses() throws {
        let recipes = try Fixture.decode(RecipeList.self, "recipes")
        XCTAssertTrue(recipes.recipes.contains { $0.name == "Burger" })
        _ = try Fixture.decode(RecipeVersions.self, "recipe-versions")
        let menu = try Fixture.decode(MenuCatalog.self, "menu")
        XCTAssertFalse(menu.items.isEmpty)
        let team = try Fixture.decode(Team.self, "team")
        XCTAssertEqual(team.canManageAll, true)
        XCTAssertTrue(team.members.allSatisfy { $0.canSetPin != nil && $0.canRemove != nil && $0.canResetPassword != nil })
        _ = try Fixture.decode(DeviceList.self, "devices")
        let setup = try Fixture.decode(SetupProgress.self, "setup-in-progress")
        XCTAssertFalse(setup.complete)
        XCTAssertNotNil(setup.nextStep)
        // Setup is two parts: the kitchen first, stock afterwards.
        XCTAssertEqual(setup.parts.map(\.key), ["kitchen", "stock"])
        XCTAssertEqual(setup.parts.flatMap { $0.steps.map(\.key) }, setup.steps.map(\.key))
        XCTAssertEqual(setup.parts[0].steps.map(\.key), ["location", "pos_connect", "pos_map", "menu", "stations", "routing", "device", "team", "test_ticket"])
        XCTAssertEqual(setup.parts[1].steps.map(\.key), ["recipes", "opening_count"])
        XCTAssertFalse(setup.kitchenLive)
        XCTAssertEqual(setup.completedCount, setup.steps.filter(\.done).count)
        XCTAssertLessThan(setup.coverage.tracked, setup.coverage.total)
        let complete = try Fixture.decode(SetupProgress.self, "setup-complete")
        XCTAssertTrue(complete.complete)
        XCTAssertTrue(complete.kitchenLive)
        XCTAssertTrue(complete.parts.allSatisfy(\.done))
        // The menu carries the POS's categories, each with how far it is routed.
        XCTAssertEqual(menu.categories.reduce(0) { $0 + $1.items }, menu.items.count)
        XCTAssertEqual(menu.categories.last?.name, nil, "Items filed under no category come last")
        for category in menu.categories {
            let items = menu.items.filter { $0.category == category.name }
            XCTAssertEqual(items.count, category.items)
            XCTAssertEqual(items.filter { !$0.stationIds.isEmpty }.count, category.routed)
        }
    }

    func testOperationsResponses() throws {
        _ = try Fixture.decode(Overview.self, "overview")
        let integration = try Fixture.decode(IntegrationStatus.self, "integration")
        XCTAssertEqual(integration.connection?.provider, "simulated")
        let choices = try Fixture.decode(ProviderLocations.self, "provider-locations")
        XCTAssertEqual(choices.locations.count, 2)
        XCTAssertEqual(choices.mappedLocationId, choices.locations.first?.externalLocationId)
        let open = try Fixture.decode(ExceptionList.self, "exceptions-open").exceptions
        XCTAssertFalse(open.isEmpty)
        XCTAssertTrue(open.allSatisfy { $0.itemName != nil && ProblemFix($0) != nil }, "every recorded problem names its dish and has its step")
        let resolved = try Fixture.decode(ExceptionList.self, "exceptions-resolved")
        XCTAssertNotNil(resolved.exceptions.first?.resolvedBy)
        XCTAssertFalse(try Fixture.decode(AuditLog.self, "audit").events.isEmpty)
        _ = try Fixture.decode(DailyReview.self, "daily-review")
        // Today: every number is the length of the list behind it.
        let today = try Fixture.decode(Today.self, "today")
        XCTAssertEqual(today.targetTicketMinutes, 10)
        XCTAssertEqual(Set(today.tickets.filter { $0.handedOffAt != nil }.map(\.orderId)).count, today.numbers.ordersCompleted)
        XCTAssertEqual(today.tickets.filter(\.late).count, today.numbers.lateOrders)
        XCTAssertEqual(today.remakes.count, today.numbers.remakes)
        XCTAssertEqual(today.low.count, today.numbers.runningLow)
        XCTAssertLessThanOrEqual(today.coverage.tracked, today.coverage.total)
        XCTAssertGreaterThan(today.coverage.total, 0)
        XCTAssertEqual(today.waste.count, today.numbers.wasted)
        XCTAssertFalse(today.attention.inRecovery)
        XCTAssertNotNil(today.attention.pos)
        XCTAssertNotNil(today.attention.lateNow)
        XCTAssertEqual(today.attention.oldTickets, today.oldTickets?.count)
        // An order that was handed off says how long it was in the kitchen.
        let handedOff = try Fixture.decode(OrderDetail.self, "order-0044")
        XCTAssertNotNil(handedOff.runs.first?.seconds)
        XCTAssertNotNil(handedOff.runs.first?.handedOffAt)
        let beef = try Fixture.decode(IngredientDetail.self, "ingredient-beef").ingredient
        XCTAssertNotNil(Quantity.decimal(beef.usedToday), "An ingredient says what it used today")
        XCTAssertNotNil(Quantity.decimal(beef.wastedToday), "An ingredient says what was wasted today")
        XCTAssertNil(try Fixture.decode(RecoveryStatus.self, "recovery-none").recoveryCase)
    }

    func testErrorsCarryActionableDetail() throws {
        func error(_ name: String, status: Int) throws -> APIError {
            let data = try Fixture.data(name)
            let json = try RelayJSON.decoder.decode(JSONValue.self, from: data)
            let body = try XCTUnwrap(json["error"])
            let reasons = body["reasons"]?.arrayValue?.compactMap(\.stringValue) ?? []
            return APIError.server(status: status, code: body["code"]?.stringValue ?? "", message: body["message"]?.stringValue ?? "",
                                   reasons: reasons, retryAfterSeconds: nil)
        }
        let blocked = try error("error-handoff-blocked", status: 409)
        XCTAssertEqual(blocked.code, "HANDOFF_BLOCKED")
        // Each reason names what is in the way, e.g. "Waiting for Grill · 2 Burger".
        guard case let .server(_, _, _, reasons, _) = blocked else { return XCTFail("expected a server error") }
        XCTAssertTrue(reasons.contains { $0.hasPrefix("Waiting for Grill") })
        XCTAssertTrue(reasons.contains { $0.hasPrefix("Waiting for Assembly") })
        XCTAssertTrue(blocked.isConflict)
        // A blocked handoff is not "changed on another device": nothing moved, work is still open.
        XCTAssertFalse(blocked.changedElsewhere)
        XCTAssertEqual(blocked.title, "Can’t hand off yet")

        let conflict = try error("error-version-conflict", status: 409)
        XCTAssertEqual(conflict.code, "ATTEMPT_VERSION_CONFLICT")
        XCTAssertTrue(conflict.changedElsewhere)
        XCTAssertEqual(conflict.title, "This changed on another device")

        // The same status covers refusals about what was typed; those keep the plain heading.
        for code in ["EMAIL_IN_USE", "STATION_EXISTS", "INGREDIENT_EXISTS", "PAIRING_CODE_EXPIRED", "INVITATION_EXPIRED", "CONNECTION_EXISTS", "STATION_IN_ROUTING"] {
            let refusal = APIError.server(status: 409, code: code, message: "", reasons: [], retryAfterSeconds: nil)
            XCTAssertFalse(refusal.changedElsewhere, code)
            XCTAssertEqual(refusal.title, "Couldn’t do that", code)
        }
        for code in ["ORDER_VERSION_CONFLICT", "RUN_VERSION_CONFLICT", "TASK_ALREADY_STARTED", "ALREADY_HANDED_OFF", "AUTHORITY_EPOCH_MISMATCH"] {
            XCTAssertTrue(APIError.server(status: 409, code: code, message: "", reasons: [], retryAfterSeconds: nil).changedElsewhere, code)
        }
        XCTAssertEqual(APIError.unreachable.title, "Not sent")

        XCTAssertEqual(try error("error-permission-denied", status: 403).code, "PERMISSION_DENIED")
        XCTAssertEqual(try error("error-not-found", status: 404).code, "NOT_FOUND")
        let wrongPassword = try error("error-invalid-credentials", status: 401)
        XCTAssertEqual(wrongPassword.code, "INVALID_CREDENTIALS")
        // Same status as an ended session, but it must reach the person who typed it.
        XCTAssertTrue(wrongPassword.isWrongSecret)
        XCTAssertEqual(wrongPassword.title, "That didn’t match")
        XCTAssertTrue(APIError.server(status: 401, code: "INVALID_PIN", message: "", reasons: [], retryAfterSeconds: nil).isWrongSecret)
        XCTAssertFalse(APIError.server(status: 401, code: "SESSION_EXPIRED", message: "", reasons: [], retryAfterSeconds: nil).isWrongSecret)
    }

    func testStreamEventsProveContinuity() throws {
        struct Recorded: Decodable {
            let event: String
            let data: StreamPayload
        }
        let events = try Fixture.decode([Recorded].self, "stream-events")
        XCTAssertEqual(events.first?.event, "stream.open")
        var last = try XCTUnwrap(events.first?.data.cursor)
        for recorded in events.dropFirst() where recorded.event != "heartbeat" {
            let cursor = try XCTUnwrap(recorded.data.cursor)
            XCTAssertEqual(recorded.data.previousCursor, last, "\(recorded.event) must follow the last cursor the client was told")
            let previous = try XCTUnwrap(StreamCursor(last))
            let next = try XCTUnwrap(StreamCursor(cursor))
            XCTAssertGreaterThan(next.sequence, previous.sequence)
            last = cursor
        }
    }
}

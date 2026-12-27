import Foundation
import XCTest
@testable import Relay

/// What the owner's screens work out for themselves: see `OwnerWork.swift` and `AccessWords.swift`.
final class ServiceDayTests: XCTestCase {
    private func at(_ text: String) throws -> Date { try XCTUnwrap(ISO8601DateFormatter().date(from: text)) }

    func testBeforeTheStartOfTheDayItIsStillYesterday() throws {
        let newYork = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        XCTAssertEqual(ServiceDay.current(at: try at("2026-01-15T08:59:00Z"), timeZone: newYork, cutoff: "04:00"), "2026-01-14")
        XCTAssertEqual(ServiceDay.current(at: try at("2026-01-15T09:00:00Z"), timeZone: newYork, cutoff: "04:00:00"), "2026-01-15")
        XCTAssertEqual(ServiceDay.current(at: try at("2026-01-01T06:00:00Z"), timeZone: newYork, cutoff: "04:00"), "2025-12-31", "over a year's end")
        let tokyo = try XCTUnwrap(TimeZone(identifier: "Asia/Tokyo"))
        XCTAssertEqual(ServiceDay.current(at: try at("2026-01-15T20:00:00Z"), timeZone: tokyo, cutoff: "04:00"), "2026-01-16", "the restaurant's day, not the phone's")
        // The night the clocks go forward, 02:00 becomes 03:00: the day still starts at 04:00 on the wall.
        XCTAssertEqual(ServiceDay.current(at: try at("2026-03-08T07:30:00Z"), timeZone: newYork, cutoff: "04:00"), "2026-03-07")
        XCTAssertEqual(ServiceDay.current(at: try at("2026-03-08T08:00:00Z"), timeZone: newYork, cutoff: "04:00"), "2026-03-08")
    }

    func testDaysMoveAsCalendarDates() {
        XCTAssertEqual(ServiceDay.moved("2026-03-01", by: -1), "2026-02-28")
        XCTAssertEqual(ServiceDay.moved("2026-12-31", by: 1), "2027-01-01")
        XCTAssertEqual(ServiceDay.date("2026-12-24").map(ServiceDay.text), "2026-12-24")
        XCTAssertNil(ServiceDay.moved("today", by: 1))
    }
}

final class TodayRefreshTests: XCTestCase {
    private func ticket(_ seconds: Int?, late: Bool = false, sent: Bool = false,
                        closed: Bool = false, replacement: Bool = false) -> Today.Ticket {
        Today.Ticket(runId: "run", orderId: "order", displayReference: "0042", serviceType: "takeout",
                     tableRef: nil, pickupRef: nil, replacement: replacement, openedAt: .distantPast,
                     handedOffAt: sent ? .distantPast : nil, seconds: seconds, late: late, closedByManager: closed)
    }

    func testReplacementCrossesTenMinutesWithoutAnotherKitchenEvent() {
        // A fresh server read still reports on time at exactly 600 seconds.
        XCTAssertEqual(Today.nextLateCheck(in: [ticket(598, replacement: true)], targetMinutes: 10), .seconds(3))
        XCTAssertEqual(Today.nextLateCheck(in: [ticket(600, replacement: true)], targetMinutes: 10), .seconds(1))
        XCTAssertNil(Today.nextLateCheck(in: [ticket(601, late: true, replacement: true)], targetMinutes: 10))
    }

    func testOnlyTheNextOpenTicketNeedsAWakeup() {
        let done = [ticket(59, sent: true), ticket(nil, closed: true), ticket(90, late: true)]
        XCTAssertNil(Today.nextLateCheck(in: done, targetMinutes: 1))
        XCTAssertNil(Today.nextLateCheck(in: [], targetMinutes: 1))
        XCTAssertEqual(Today.nextLateCheck(in: done + [ticket(15), ticket(57)], targetMinutes: 1), .seconds(4))
        XCTAssertEqual(Today.nextLateCheck(in: [ticket(19), ticket(61, late: true)], targetMinutes: 1), .seconds(42))
    }
}

final class TodayAttentionTests: XCTestCase {
    private func attention(late: Int? = 0, old: Int? = 0, decisions: Int = 0, problems: Int = 0, recovery: Bool = false, pos: String? = "connected") throws -> Today.Attention {
        let place = pos.map { "{\"status\":\"\($0)\",\"displayName\":\"Simulated POS\"}" } ?? "null"
        var json = "\"needsDecision\":\(decisions),\"openExceptions\":\(problems),\"unclassifiedPortions\":0,\"inRecovery\":\(recovery),\"pos\":\(place)"
        if let late { json += ",\"lateNow\":\(late)" }
        if let old { json += ",\"oldTickets\":\(old)" }
        return try RelayJSON.decoder.decode(Today.Attention.self, from: Data("{\(json)}".utf8))
    }

    func testTheMostUrgentThingComesFirst() throws {
        let everything = try attention(late: 2, old: 1, decisions: 3, problems: 4, recovery: true, pos: "disconnected")
        XCTAssertEqual(TodayAttention.list(everything, hasPOS: true, seesProblems: true).map(\.kind), [.recovery, .late, .oldTickets, .decisions, .posOff, .problems])
        let service = try attention(late: 1, decisions: 1, pos: "degraded")
        XCTAssertEqual(TodayAttention.list(service, hasPOS: true, seesProblems: true).map(\.text),
                       ["1 order is late right now", "1 order needs a decision", "The POS connection needs a look"])
    }

    func testNothingToDoIsNothing() throws {
        XCTAssertTrue(TodayAttention.list(try attention(), hasPOS: true, seesProblems: true).isEmpty)
        XCTAssertTrue(TodayAttention.list(try attention(late: nil, old: nil), hasPOS: true, seesProblems: true).isEmpty, "an older server says nothing about these")
    }

    func testOnlyWhatConcernsThisPersonAndPlace() throws {
        let demo = try attention(problems: 1, pos: nil)
        XCTAssertTrue(TodayAttention.list(demo, hasPOS: false, seesProblems: false).isEmpty)
        XCTAssertEqual(TodayAttention.list(demo, hasPOS: true, seesProblems: true).map(\.kind), [.posOff, .problems])
    }
}

final class ProblemFixTests: XCTestCase {
    private func problem(_ type: String, status: String = "open", source: String = "order_line", sourceId: String? = "s", item: String? = "Burger",
                         menuItemId: String? = nil, recipeId: String? = nil, state: String? = nil, resolution: String? = nil) throws -> ExceptionList.Item {
        func text(_ value: String?) -> String { value.map { "\"\($0)\"" } ?? "null" }
        let json = """
        {"id":"p","type":"\(type)","jobState":\(text(state)),"sourceType":"\(source)","sourceId":\(text(sourceId)),"summary":"The server's words","status":"\(status)","resolution":\(text(resolution)),
         "resolutionNote":null,"resolvedAt":null,"resolvedBy":null,"createdAt":"2026-01-15T17:30:00.000Z","orderId":"o","orderReference":"0042",
         "itemName":\(text(item)),"menuItemId":\(text(menuItemId)),"recipeId":\(text(recipeId))}
        """
        return try RelayJSON.decoder.decode(ExceptionList.Item.self, from: Data(json.utf8))
    }

    func testLegacyHistoryIsNotConfirmation() throws {
        for state in [nil, "pending", "needs_review", "leased", "retry_wait", "succeeded"] as [String?] {
            let entry = try problem("ORDER_INTAKE_FAILED", status: "resolved", source: "job", state: state, resolution: "reprocessed")
            XCTAssertEqual(entry.explanation == POSWork.label("succeeded"), state == "succeeded")
        }
    }

    func testDismissedNoticeCanStillLeadToFailedWorkInADemo() throws {
        for state in ["needs_review", "leased", "pending", "succeeded"] {
            let row = try problem("ORDER_INTAKE_FAILED", status: "resolved", source: "job", state: state, resolution: "dismissed")
            XCTAssertEqual(row.retryJobID, state == "needs_review" ? "s" : nil)
            XCTAssertNotEqual(row.explanation, POSWork.label("succeeded"))
        }
    }

    func testOnlyTheWorkerCanFixAJob() throws {
        for type in ["ORDER_INTAKE_FAILED", "RECONCILIATION_FAILED"] {
            let legacy = try problem(type, source: "job")
            XCTAssertFalse(legacy.outcomes.contains("fixed"))
            XCTAssertNotNil(legacy.closingEffect)
            XCTAssertNil(legacy.retryJobID)
            XCTAssertFalse(legacy.canRecordOutcome)
            let failed = try problem(type, source: "job", state: "needs_review")
            XCTAssertEqual(failed.retryJobID, "s")
            XCTAssertTrue(failed.canRecordOutcome)
            XCTAssertEqual(failed.outcomes, ["accepted", "dismissed"])
            for state in ["pending", "retry_wait", "leased"] {
                let item = try problem(type, source: "job", state: state)
                XCTAssertTrue(POSWork.active(item.jobState))
                XCTAssertFalse(item.canRecordOutcome)
                XCTAssertNil(item.retryJobID)
                XCTAssertNotEqual(POSWork.label(item.jobState), POSWork.label("succeeded"))
            }
        }
    }

    func testEachProblemHasItsStep() throws {
        XCTAssertEqual(ProblemFix(try problem("UNROUTED_ITEM", menuItemId: "m")), .chooseStations)
        XCTAssertEqual(ProblemFix(try problem("UNROUTED_ITEM")), .refreshMenu)
        XCTAssertEqual(ProblemFix(try problem("MISSING_RECIPE", menuItemId: "m")), .writeRecipe(menuItemId: "m"))
        XCTAssertEqual(ProblemFix(try problem("MISSING_RECIPE", menuItemId: "m", recipeId: "r")), .editRecipe(recipeId: "r"), "it has one by now")
        XCTAssertEqual(ProblemFix(try problem("UNMAPPED_MODIFIER", menuItemId: "m", recipeId: "r")), .editRecipe(recipeId: "r"))
        XCTAssertEqual(ProblemFix(try problem("NEGATIVE_STOCK", source: "ingredient", sourceId: "i")), .checkStock(ingredientId: "i"))
        XCTAssertNil(ProblemFix(try problem("AMBIGUOUS_REVISION")))
        XCTAssertNil(ProblemFix(try problem("MISSING_RECIPE")))
    }

    func testTheStepIsOfferedToWhoMayTakeIt() {
        let cook: (String) -> Bool = { $0 == "recipes.manage" }
        XCTAssertTrue(ProblemFix.chooseStations.allowed(cook))
        XCTAssertTrue(ProblemFix.editRecipe(recipeId: "r").allowed(cook))
        XCTAssertFalse(ProblemFix.refreshMenu.allowed(cook))
        XCTAssertFalse(ProblemFix.countStock.allowed(cook))
        XCTAssertFalse(ProblemFix.refreshMenu.whoCan.isEmpty)
    }

    func testTheProblemIsNamedAfterTheDish() throws {
        XCTAssertEqual(try problem("UNROUTED_ITEM", menuItemId: "m").title, "Burger has no station")
        XCTAssertEqual(try problem("UNROUTED_ITEM").title, "Burger is not in the menu yet")
        XCTAssertEqual(try problem("UNROUTED_ITEM", item: nil, menuItemId: "m").title, "Item without a station")
        XCTAssertTrue(try problem("UNROUTED_ITEM", menuItemId: "m").explanation.contains("#0042"))
        XCTAssertEqual(try problem("UNROUTED_ITEM", status: "resolved").explanation, "The server's words", "what is over keeps its record")
        XCTAssertEqual(try problem("MISSING_RECIPE").explanation, "The server's words")
    }

    /// The server refuses "fixed" while the kitchen still waits for the dish, so it is not offered.
    func testADishWithoutAStationIsNotClosedAsFixed() throws {
        XCTAssertEqual(try problem("UNROUTED_ITEM", menuItemId: "m").outcomes, ["accepted", "dismissed"])
        XCTAssertEqual(try problem("UNROUTED_ITEM", menuItemId: "m").closingEffect, "The kitchen will not make this dish for this order.")
        XCTAssertEqual(try problem("MISSING_RECIPE").outcomes, ["fixed", "accepted", "dismissed"])
        XCTAssertNil(try problem("MISSING_RECIPE").closingEffect)
    }
}

final class TicketClosingTests: XCTestCase {
    /// The recorded order, with its first ticket as a late one would be.
    private func run(_ states: [String], outcome: String? = nil) throws -> OrderDetail.Run {
        var order = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("order-0042")) as? [String: Any])
        var runs = try XCTUnwrap(order["runs"] as? [[String: Any]])
        let attempt = try XCTUnwrap((runs[0]["attempts"] as? [[String: Any]])?.first)
        runs[0]["attempts"] = states.enumerated().map { index, state in
            attempt.merging(["id": "a\(index)", "state": state, "current": state != "voided"]) { $1 }
        }
        runs[0]["canClose"] = true
        if let outcome {
            runs[0]["closedOutcome"] = outcome
            runs[0]["closedBy"] = "Dana Owner"
        }
        order["runs"] = runs
        let detail = try RelayJSON.decoder.decode(OrderDetail.self, from: JSONSerialization.data(withJSONObject: order))
        return try XCTUnwrap(detail.runs.first)
    }

    func testItSaysWhatHappensToTheStock() throws {
        let late = TicketClosing(try run(["queued", "queued", "preparing", "ready", "voided"]))
        XCTAssertEqual(late.untouched, 2)
        XCTAssertEqual(late.started, 2)
        XCTAssertEqual(late.effect(cooked: true), "Deducts the ingredients of the 2 portions nobody started.")
        XCTAssertEqual(late.effect(cooked: false), "Deducts nothing for the 2 portions nobody started.")
        XCTAssertTrue(late.needsDisposition(cooked: false))
        XCTAssertFalse(late.needsDisposition(cooked: true))
        XCTAssertFalse(TicketClosing(try run(["queued"])).needsDisposition(cooked: false), "nothing was started, so nothing to ask")
        XCTAssertEqual(TicketClosing(try run(["ready"])).effect(cooked: true), "Every portion was started, so nothing more is deducted from stock.")
    }

    func testAClosedTicketSaysWhoAndHow() throws {
        XCTAssertNil(TicketClosing.record(try run(["queued"])))
        XCTAssertEqual(TicketClosing.record(try run(["queued"], outcome: "cooked")), "Closed by Dana Owner: it was cooked.")
        XCTAssertEqual(TicketClosing.record(try run(["queued"], outcome: "not_cooked")), "Closed by Dana Owner: it was not cooked.")
    }
}

final class OwnerWordsTests: XCTestCase {
    func testTheyCountWhatTheServerCounted() {
        XCTAssertEqual(OwnerWords.ordersSent("Soup", 0), "Soup has its station. No orders were waiting.")
        XCTAssertEqual(OwnerWords.ordersSent("Soup", 1), "Soup has its station. 1 order was sent to the kitchen.")
        XCTAssertEqual(OwnerWords.ordersSent("Soup", 3), "Soup has its station. 3 orders were sent to the kitchen.")
        XCTAssertEqual(OwnerWords.workMoved(to: "Grill", portions: 2, dishes: 4, future: true), "2 portions moved to Grill. New orders go there too.")
        XCTAssertEqual(OwnerWords.workMoved(to: "Grill", portions: 1, dishes: 0, future: false), "1 portion moved to Grill.")
        XCTAssertTrue(OwnerWords.removed("Sam", stillElsewhere: true).contains("other location"))
        XCTAssertFalse(OwnerWords.removed("Sam", stillElsewhere: false).contains("other location"))
    }

    func testRefusalsSayWhatToDoNext() {
        func refused(_ code: String, status: Int = 409, wait: Int? = nil) -> APIError {
            .server(status: status, code: code, message: "The server's words", reasons: [], retryAfterSeconds: wait)
        }
        XCTAssertTrue(refused("CODE_USED").worded(for: .passwordCode).message.contains("ask the owner"))
        XCTAssertTrue(refused("ACCOUNT_NOT_YOURS").worded(for: .passwordCode).message.contains("another restaurant"))
        XCTAssertTrue(refused("INVALID_CREDENTIALS", status: 401).worded(for: .invitation).message.contains("already use"))
        XCTAssertTrue(refused("ROLE_DIFFERS").worded(for: .invitation).message.contains("same role"))
        XCTAssertNotEqual(refused("RATE_LIMITED", status: 429, wait: 600).worded(for: .password).message, "The server's words")
        XCTAssertTrue(refused("INVALID_RECOVERY_CODE", status: 422).worded(for: .recovery).message.contains("Check both"))
        // The code stays, so the app still knows what kind of refusal it is.
        XCTAssertEqual(refused("CODE_USED").worded(for: .passwordCode).code, "CODE_USED")
        XCTAssertTrue(refused("CODE_EXPIRED").worded(for: .passwordCode).message.contains("Ask the owner"), "the app's words, so that they are in the reader's language")
        XCTAssertEqual(refused("SOMETHING_NEW").worded(for: .passwordCode).message, "The server's words", "what this build does not know is shown as it came")
        XCTAssertEqual(refused("NOT_FOUND", status: 404).worded(for: .password).message, "The server's words", "not a code")
    }
}

final class AddedLocationTests: XCTestCase {
    private func session(_ places: [(id: String, name: String)]) throws -> SessionOverview {
        let locations = places.map {
            "{\"id\":\"\($0.id)\",\"name\":\"\($0.name)\",\"timezone\":\"UTC\",\"serviceDayCutoff\":\"04:00\",\"authorityEpoch\":1,\"status\":\"active\",\"permissions\":[]}"
        }
        let json = """
        {"user":{"id":"u","displayName":"Dana"},"sessionKind":"password","expiresAt":"2026-01-15T17:30:00.000Z","device":null,"environment":{"name":"local","label":"Local","synthetic":true},"idleLockSeconds":120,
         "businesses":[{"id":"b","name":"Harbor","synthetic":true,"demo":false,"role":"owner","membershipId":"m","locations":[\(locations.joined(separator: ","))]}]}
        """
        return try RelayJSON.decoder.decode(SessionOverview.self, from: Data(json.utf8))
    }

    func testALostAnswerFindsTheLocationItMade() throws {
        let before = try session([("one", "Main")])
        let after = try session([("one", "Main"), ("two", "Harbor branch")])
        XCTAssertEqual(after.added(named: " harbor Branch ", to: "b", since: before), "two")
        XCTAssertNil(after.added(named: "Main", to: "b", since: before), "a name taken long ago is not the one just added")
        XCTAssertNil(after.added(named: "Harbor branch", to: "other", since: before))
    }
}

/// Fields the server may leave empty, which the recorded responses always fill.
final class EmptyFieldTests: XCTestCase {
    private func change(_ fixture: String, _ edit: (inout [String: Any]) throws -> Void) throws -> Data {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data(fixture)) as? [String: Any])
        try edit(&object)
        return try JSONSerialization.data(withJSONObject: object)
    }

    func testAManagerSeesTheKitchenTeamWithoutEmails() throws {
        let team = try RelayJSON.decoder.decode(Team.self, from: change("team") { team in
            team["canManageAll"] = false
            team["invitations"] = [Any]()
            let members = try XCTUnwrap(team["members"] as? [[String: Any]])
            team["members"] = members.map { $0.merging(["email": NSNull(), "canSetPin": true, "canRemove": true, "canResetPassword": false]) { $1 } }
        })
        XCTAssertEqual(team.canManageAll, false)
        XCTAssertTrue(team.members.allSatisfy { $0.email == nil && $0.canSetPin == true && $0.canRemove == true })
    }

    func testATicketAManagerClosedHasNoTime() throws {
        let today = try RelayJSON.decoder.decode(Today.self, from: change("today") { today in
            var tickets = try XCTUnwrap(today["tickets"] as? [[String: Any]])
            tickets[0]["seconds"] = NSNull()
            tickets[0]["closedByManager"] = true
            today["tickets"] = tickets
            today["oldTickets"] = [["runId": "r", "orderId": "o", "displayReference": "0007", "serviceType": "dine_in", "tableRef": "4", "pickupRef": NSNull(),
                                    "openedAt": "2026-01-14T20:00:00.000Z"]]
        })
        XCTAssertNil(today.tickets[0].seconds)
        XCTAssertEqual(today.tickets[0].closedByManager, true)
        XCTAssertEqual(today.oldTickets?.map(\.displayReference), ["0007"])
    }
}

final class InvitationRequirementsTests: XCTestCase {
    func testRoleChangesAndCorrections() {
        func check(_ name: String = "María", _ email: String = "maria@example.test", support: Bool = false, reason: String = "", permission: Bool = true) -> InvitationRequirements {
            InvitationRequirements(name: name, email: email, support: support, reason: reason, hasPermission: permission)
        }
        XCTAssertNotNil(check("  ").nameProblem)
        XCTAssertNotNil(check(String(repeating: "A", count: 121)).nameProblem)
        for invalid in ["", "abc@", "a@b.c", "a b@example.test", "a@@example.test"] {
            XCTAssertNotNil(check("María", invalid).emailProblem)
        }
        XCTAssertNotNil(check(permission: false).permissionProblem)
        XCTAssertTrue(check().ready)
        for invalid in ["", "xy", "abc", " 123456789 ", String(repeating: "x", count: 301)] {
            let support = check(support: true, reason: invalid, permission: false)
            XCTAssertNotNil(support.reasonProblem)
            XCTAssertNil(support.permissionProblem)
            XCTAssertFalse(support.ready)
        }
        XCTAssertTrue(check(support: true, reason: "Check sync", permission: false).ready)
        XCTAssertTrue(check(support: false, reason: "xy").ready)
    }
}

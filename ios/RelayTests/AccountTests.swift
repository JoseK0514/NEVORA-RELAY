import XCTest
@testable import Relay

/// The person's own account: codes by email, what is typed, where they are signed in, and the end of it.
final class AccountTests: XCTestCase {
    private func challenge(_ id: String) -> EmailChallenge { EmailChallenge(challengeId: id, expiresInSeconds: 600, resendAfterSeconds: 30) }
    private func refusal(_ code: String, _ status: Int = 409) -> APIError {
        .server(status: status, code: code, message: "the server's words", reasons: [], retryAfterSeconds: nil)
    }

    // MARK: Recorded answers of the real API

    func testTheRecordedAnswersAreRead() throws {
        XCTAssertEqual(try Fixture.decode(EmailChallenge.self, "challenge").resendAfterSeconds, 30)
        let meta = try Fixture.decode(ServerMeta.self, "meta")
        XCTAssertTrue(meta.sendsEmail)
        XCTAssertEqual(meta.trustedDeviceDays, 30)
        let owner = try Fixture.decode(SessionOverview.self, "session-owner").user
        XCTAssertNotNil(owner.emailConfirmed)
        XCTAssertEqual(owner.hasPassword, true)
        let list = try Fixture.decode(SignInList.self, "sessions")
        XCTAssertEqual(list.others, 2)
        XCTAssertEqual(list.ordered.map(\.current), [true, false, false])
        XCTAssertEqual(list.ordered.map(\.name), ["Unknown device", "iPhone", "Unknown device"])
        let preview = try Fixture.decode(DeletionPreview.self, "account-deletion")
        XCTAssertEqual(preview.owned.map(\.openTickets), [3])
        XCTAssertEqual(preview.owned.map(\.pairedDevices), [2])
    }

    func testAServerWithoutMailLeavesItOut() throws {
        var recorded = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("meta")) as? [String: Any])
        for email in [["available": false], nil] as [[String: Bool]?] {
            recorded["email"] = email
            let meta = try RelayJSON.decoder.decode(ServerMeta.self, from: JSONSerialization.data(withJSONObject: recorded))
            XCTAssertFalse(meta.sendsEmail)
        }
    }

    // MARK: What is typed

    func testACodeIsReadHoweverItWasPasted() {
        XCTAssertEqual(EmailCode.digits(in: "123 456"), "123456")
        XCTAssertEqual(EmailCode.digits(in: "123-456\n"), "123456")
        XCTAssertEqual(EmailCode.digits(in: "Your Relay code is 123456"), "123456")
        XCTAssertEqual(EmailCode.digits(in: "1234567"), "123456")
        XCTAssertFalse(EmailCode.isComplete("12345"))
        XCTAssertTrue(EmailCode.isComplete("12 34 56"))
    }

    func testAPastedAddressLosesItsSpaces() {
        XCTAssertEqual(Typed.email(" mia@example.test \n"), "mia@example.test")
        XCTAssertTrue(Typed.isEmail(" mia@example.test"))
        for wrong in ["", "mia", "mia@", "@example.test", "mia@example", "mia@example.", "mia@@example.test"] { XCTAssertFalse(Typed.isEmail(wrong), wrong) }
        XCTAssertEqual(Typed.emailProblem("  "), "Enter your email.")
        XCTAssertEqual(Typed.emailProblem("mia"), "Check the email address.")
    }

    func testAPinSaysWhatIsWrongAndNothingWhileItIsBeingTyped() {
        XCTAssertNil(Typed.pinProblem(""))
        XCTAssertNil(Typed.pinProblem("12"))
        XCTAssertNil(Typed.pinProblem("48271537"))
        XCTAssertNotNil(Typed.pinProblem("48 27"))
        XCTAssertNotNil(Typed.pinProblem("48a7"))
        XCTAssertNotNil(Typed.pinProblem("482715370"))
        XCTAssertFalse(Typed.isPin("482"))
        XCTAssertTrue(Typed.isPin("4827"))
    }

    // MARK: Codes

    @MainActor func testACodeFromAnEarlierMessageStillWorks() async throws {
        var asked = EmailChallenges(challenge("first"))
        asked.add(challenge("second"))
        var tried: [String] = []
        try await asked.use { id in
            tried.append(id)
            if id == "second" { throw self.refusal("INVALID_CODE", 422) }
        }
        XCTAssertEqual(tried, ["second", "first"])
    }

    @MainActor func testWhenNoCodeFitsTheNewestAnswerIsGiven() async {
        var asked = EmailChallenges(challenge("first"))
        asked.add(challenge("second"))
        do {
            try await asked.use { id in throw self.refusal(id == "second" ? "INVALID_CODE" : "CODE_EXPIRED", 422) }
            XCTFail("No code fits")
        } catch {
            XCTAssertEqual((error as? APIError)?.code, "INVALID_CODE")
        }
    }

    @MainActor func testAnyOtherAnswerStopsTheTrying() async {
        var asked = EmailChallenges(challenge("first"))
        asked.add(challenge("second"))
        var tries = 0
        do {
            try await asked.use { _ in
                tries += 1
                throw APIError.unreachable
            }
            XCTFail("There was no answer")
        } catch {
            XCTAssertEqual(tries, 1)
        }
    }

    func testTheWaitCountsDownToNothing() {
        let now = Date(timeIntervalSince1970: 1_000)
        let wait = Wait(seconds: 30, from: now)
        XCTAssertEqual(wait.secondsLeft(now: now), 30)
        XCTAssertEqual(wait.secondsLeft(now: now.addingTimeInterval(29.5)), 1)
        XCTAssertEqual(wait.secondsLeft(now: now.addingTimeInterval(30)), 0)
        XCTAssertEqual(wait.secondsLeft(now: now.addingTimeInterval(300)), 0)
    }

    /// Nobody learns here whether an address has an account.
    func testAskingForACodeNeverSaysThatThereIsAnAccount() {
        for use in [EmailCodeUse.signIn, .newPassword] {
            XCTAssertTrue(use.sent(to: "mia@example.test").hasPrefix("If mia@example.test is"), use.sent(to: "mia@example.test"))
        }
    }

    // MARK: Refusals in words

    func testRefusalsSayWhatToDoNext() {
        XCTAssertTrue(refusal("CODE_EXPIRED").worded(for: .emailCode).message.contains("Send a new one"))
        XCTAssertTrue(refusal("CODE_EXPIRED").worded(for: .passwordCode).message.contains("Ask the owner"))
        XCTAssertTrue(refusal("PIN_REQUIRED", 422).worded(for: .invitation).message.contains("needs a PIN"))
        for code in ["INVALID_CODE", "INVALID_EMAIL", "SAME_EMAIL", "WRONG_PASSWORD", "SAME_PASSWORD", "NO_PASSWORD", "HAS_PASSWORD", "EMAIL_CONFIRMED",
                     "EMAIL_NOT_CONFIRMED", "EMAIL_NOT_AVAILABLE", "OWNERS_ONLY", "RESTAURANTS_CHANGED"] {
            XCTAssertNotEqual(refusal(code, 422).worded(for: .account).message, "the server's words", code)
        }
        let wait = APIError.server(status: 429, code: "RATE_LIMITED", message: "", reasons: [], retryAfterSeconds: 90)
        XCTAssertTrue(wait.worded(for: .emailCode).message.contains("2 min"))
    }

    /// The wrong password for signing in does not say whether the address is known.
    func testAWrongSignInIsNeutral() {
        let words = refusal("INVALID_CREDENTIALS", 401).worded(for: .signIn).message
        XCTAssertEqual(words, "That email and password don’t match an account. Check both and try again.")
    }

    // MARK: Deleting

    private func preview(_ managers: [String]) throws -> DeletionPreview {
        let people = managers.map { "{\"membershipId\":\"\($0)\",\"displayName\":\"\($0)\"}" }.joined(separator: ",")
        let json = """
        {"restaurants":[
          {"businessId":"mine","name":"Mine","role":"owner","openTickets":2,"pairedDevices":1,"locations":1,"canHandTo":[\(people)]},
          {"businessId":"job","name":"Job","role":"manager","openTickets":0,"pairedDevices":0,"locations":1,"canHandTo":[]}],
         "hasPassword":true,"emailConfirmed":true}
        """
        return try RelayJSON.decoder.decode(DeletionPreview.self, from: Data(json.utf8))
    }

    func testEveryOwnedRestaurantIsDecidedByThePerson() throws {
        let preview = try preview(["mia"])
        var plan = DeletionPlan()
        XCTAssertEqual(plan.undecided(in: preview)?.name, "Mine", "nothing is chosen for them, and a job is not theirs to decide")
        plan["mine"] = .handOver(membershipId: "mia")
        XCTAssertNil(plan.undecided(in: preview))
        XCTAssertEqual(plan.closing(in: preview), [])
        XCTAssertEqual(plan.json(for: preview), [["businessId": "mine", "action": "hand_over", "membershipId": "mia"]])
        plan["mine"] = .close
        XCTAssertEqual(plan.closing(in: preview), ["Mine"])
        XCTAssertEqual(plan.json(for: preview), [["businessId": "mine", "action": "close"]])
    }

    func testAChoiceThatNoLongerHoldsIsMadeAgain() throws {
        var plan = DeletionPlan()
        plan["mine"] = .handOver(membershipId: "mia")
        try plan.keepWhatHolds(in: preview(["mia", "max"]))
        XCTAssertEqual(plan["mine"], .handOver(membershipId: "mia"))
        try plan.keepWhatHolds(in: preview(["max"]))
        XCTAssertNil(plan["mine"], "Mia has left")
    }

    @MainActor func testALostAnswerIsAskedAgainAndAnAccountThatIsGoneIsDone() async throws {
        var answers: [Error?] = [APIError.unreachable, refusal("ACCOUNT_DELETED", 401)]
        var asked = 0
        try await AccountDeletion.carryOut(pauses: [.zero, .zero]) {
            asked += 1
            if let error = answers.removeFirst() { throw error }
        }
        XCTAssertEqual(asked, 2)
    }

    @MainActor func testARefusalIsNotAskedAgain() async {
        var asked = 0
        do {
            try await AccountDeletion.carryOut(pauses: [.zero, .zero]) {
                asked += 1
                throw self.refusal("RESTAURANTS_CHANGED")
            }
            XCTFail("It was refused")
        } catch {
            XCTAssertEqual((error as? APIError)?.code, "RESTAURANTS_CHANGED")
            XCTAssertEqual(asked, 1)
        }
    }

    @MainActor func testWithoutAnyAnswerItSaysSo() async {
        var asked = 0
        do {
            try await AccountDeletion.carryOut(pauses: [.zero, .zero]) {
                asked += 1
                throw APIError.unreachable
            }
            XCTFail("There was no answer")
        } catch {
            XCTAssertEqual(asked, 3)
        }
    }

    // MARK: Two people with one name

    func testTheRoleTellsTwoPeopleWithOneNameApart() throws {
        var recorded = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("device-context")) as? [String: Any])
        recorded["staff"] = [["membershipId": "1", "displayName": "Ana", "role": "kitchen"], ["membershipId": "2", "displayName": "ana", "role": "expediter"],
                             ["membershipId": "3", "displayName": "Eli", "role": "kitchen"]]
        recorded["canUnpair"] = []
        let context = try RelayJSON.decoder.decode(DeviceContext.self, from: JSONSerialization.data(withJSONObject: recorded))
        XCTAssertEqual(context.staff.map(context.sharesName), [true, true, false])
    }

    /// A long address may continue on the next line, and nothing is added to it that can be seen.
    func testAnEmailOnTheScreenIsTheSameAddress() {
        for address in ["ana@example.test", "a.very.long-name@kitchen.example.test", "nodomain", "@", ""] {
            XCTAssertEqual(Format.email(address).filter { $0 != "\u{200B}" }, address)
        }
        XCTAssertEqual(Format.email("ana@example.test"), "ana@\u{200B}example\u{200B}.test")
        XCTAssertEqual(Format.email("longerthanten@a.b").prefix(4), "l\u{200B}o\u{200B}")
    }
}

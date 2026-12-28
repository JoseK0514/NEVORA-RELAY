import XCTest

/// Getting in and out of an account, against the real server and its test mailbox.
final class AccountTests: RelayUITestCase {
    private let newPassword = "another-kitchen-2026"

    // MARK: Getting in

    func testACodeByEmailSignsInAndStaysSignedIn() throws {
        let person = try Person("Cody Code")
        launch(reset: true)
        waitForFirstScreen()
        // The button always answers: it says what is missing and goes there.
        tap("signin-submit")
        XCTAssertEqual(waitFor(element("signin-problem"), "what is missing").label, "Enter your email.")
        XCTAssertTrue(hasCursor("signin-email"))
        // A pasted address brings a space along.
        type("\(person.email) ", into: "signin-email")
        XCTAssertEqual(element("signin-email").value as? String, person.email)
        tap("signin-submit")
        waitUntil("the password is asked for", timeout: 10) { self.element("signin-problem").label == "Enter your password." }
        capture("account-01-sign-in-missing")

        open("go-email-code", showing: "code-email")
        XCTAssertEqual(element("code-email").value as? String, person.email, "What was typed comes along")
        let keep = app.switches["keep-signed-in"].firstMatch
        XCTAssertEqual(keep.value as? String, "0", "Staying signed in is off until it is chosen")
        toggleOn("keep-signed-in")
        capture("account-02-ask-for-code")
        tap("code-send", opening: "code-field")
        XCTAssertTrue(element("code-sent-to").label.contains(person.email), "It says where the code went")
        XCTAssertFalse(element("code-again").isEnabled, "Another code takes a moment")
        let code = try Mailbox.code(to: person.email, kind: "signin")
        typeCode(wrong(code))
        waitFor(element("code-problem"), "why the code was refused", timeout: 20)
        XCTAssertTrue(hasCursor("code-field"), "The next try can begin at once")
        capture("account-03-wrong-code")
        typeCode(code)
        openMyAccountAfterSigningIn()
        capture("account-04-my-account")

        let here = try XCTUnwrap(Person.signIns(person.token).first { $0["deviceLabel"] as? String == "iPhone" }, "This phone in the list of sign-ins")
        XCTAssertEqual(here["trusted"] as? Bool, true, "It stays signed in for 30 days")

        // Restored after a cold start, without the sign-in screen.
        app.terminate()
        launch(reset: false)
        waitFor(element("today-completed").exists ? element("today-completed") : app.tabBars.buttons["Today"], "the restaurant after reopening", timeout: 90)
        XCTAssertFalse(element("signin-submit").exists)
    }

    private func openMyAccountAfterSigningIn() {
        waitFor(app.tabBars.buttons["Setup"], "the restaurant", timeout: 60)
        openMyAccount()
    }

    func testAForgottenPasswordIsReplacedByEmail() throws {
        let person = try Person("Fern Forgot")
        launch(reset: true)
        waitForFirstScreen()
        type(person.email, into: "signin-email")
        type("not-the-password", into: "signin-password")
        tap("signin-submit")
        waitUntil("the wrong password is explained in place", timeout: 30) { self.element("signin-problem").label.contains("don’t match") }
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(hasCursor("signin-password"))
        capture("account-10-wrong-password")

        open("go-forgot-password", showing: "go-password-email")
        capture("account-11-forgot-password")
        scroll(to: element("recovery-code-lost"), "what to do without the recovery code")
        XCTAssertTrue(element("recovery-code-lost").label.contains("nobody can look the code up"))
        // Every way has its way back.
        tap("go-recovery-code", opening: "recover-email")
        XCTAssertEqual(element("recover-email").value as? String, person.email)
        goBack()
        tap("go-password-code", opening: "reset-code")
        goBack()
        tap("go-password-email", opening: "code-email")
        tap("code-send", opening: "code-field")
        capture("account-12-new-password")
        typeCode(try Mailbox.code(to: person.email, kind: "reset"))
        waitUntil("the new password is next", timeout: 10) { self.hasCursor("code-password") }
        type(newPassword, into: "code-password")
        tap("code-submit")
        awaitPasswordPrompt()
        waitFor(element("one-time-code"), "the next recovery code", timeout: 60)
        tap("recovery-saved")
        waitFor(app.tabBars.buttons["Setup"], "the restaurant", timeout: 60)
        XCTAssertTrue(try Person.signsIn(person.email, newPassword))
        XCTAssertFalse(try Person.signsIn(person.email, person.password))
        XCTAssertFalse(try Person.isSignedIn(person.token), "Every earlier sign-in ended")
    }

    func testAnAccountWithoutAPasswordGetsOneLater() throws {
        let email = "paula\(Int(Date().timeIntervalSince1970))@fresh.example.test"
        launch(reset: true)
        waitForFirstScreen()
        open("go-signup", showing: "signup-name")
        type("Paula Plain", into: "signup-name")
        type(email, into: "signup-email")
        scroll(to: element("signup-by-email"), "Sign up without a password")
        tap("signup-by-email", opening: "code-field")
        typeCode(try Mailbox.code(to: email, kind: "signup"))
        waitFor(element("one-time-code"), "the recovery code", timeout: 60)
        tap("recovery-saved")
        waitFor(element("business-name"), "naming the restaurant", timeout: 40)
        // Nobody needs a restaurant to look after their account.
        open("my-account", showing: "account-name")
        capture("account-20-no-restaurant")
        tap("my-password", opening: "create-password-send")
        tap("create-password-send", opening: "code-field")
        typeCode(try Mailbox.code(to: email, kind: "proof"))
        waitUntil("the password is next", timeout: 10) { self.hasCursor("code-password") }
        type("short", into: "code-password")
        tap("code-submit")
        waitFor(element("code-password-problem"), "that it is too short", timeout: 10)
        type(newPassword, into: "code-password")
        tap("code-submit")
        awaitPasswordPrompt()
        waitFor(element("one-time-code"), "the new recovery code", timeout: 40)
        tap("code-done")
        XCTAssertTrue(try Person.signsIn(email, newPassword))
    }

    // MARK: Privacy, terms and support

    /// Before anybody signs in: the sheet comes up at the page asked for, a name or a swipe turns it.
    func testThePrivacyPolicyTheTermsAndSupport() throws {
        launch(reset: true)
        waitForFirstScreen()
        checkFooter("legal", labels: ["Privacy", "Terms", "Support"], picture: "welcome")
        readLegal(from: "legal-terms", title: "Terms and conditions", names: ["Privacy", "Terms", "Support"], picture: "legal-en")
        waitFor(element("signin-submit"), "the sign-in screen, after closing the sheet")
        for page in ["privacy", "terms", "support"] { staysOpen("legal-\(page)", page: page) }
        open("go-signup", showing: "signup-name")
        checkFooter("signup", labels: ["Privacy", "Terms", "Support"], picture: "signup")
        for page in ["terms", "privacy", "support"] { staysOpen("signup-\(page)", page: page) }

        launch(reset: true, extraArguments: ["-AppleLanguages", "(es)", "-AppleLocale", "es_PR", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        waitForFirstScreen()
        checkFooter("legal", labels: ["Privacidad", "Términos", "Soporte"], picture: "spanish-large")
        readLegal(from: "legal-terms", title: "Términos y condiciones", names: ["Privacidad", "Términos", "Soporte"], picture: "legal-es-large")
    }

    private func checkFooter(_ prefix: String, labels: [String], picture: String) {
        let links = ["privacy", "terms", "support"].map { element("\(prefix)-\($0)") }
        scroll(to: links[2], "all three links at the foot of \(picture)")
        capture("legal-links-\(picture)")
        var previous: CGRect?
        for (link, label) in zip(links, labels) {
            XCTAssertEqual(link.label, label)
            let frame = link.frame
            XCTAssertGreaterThanOrEqual(frame.width, 44)
            XCTAssertGreaterThanOrEqual(frame.height, 44)
            if let previous {
                XCTAssertTrue(frame.minX >= previous.maxX || frame.minY >= previous.maxY, "\(label) follows the previous link without overlap")
            }
            previous = frame
        }
    }

    /// One tap opens the sheet at its page, and only the person closes it.
    private func staysOpen(_ row: String, page: String, file: StaticString = #filePath, line: UInt = #line) {
        scroll(to: element(row), row, file: file, line: line)
        tap(row, file: file, line: line)
        waitFor(element("legal-title-\(page)"), "the page behind \(row)", timeout: 15, file: file, line: line)
        Thread.sleep(forTimeInterval: 2.5)
        XCTAssertTrue(element("legal-title-\(page)").exists, "The sheet behind \(row) closed by itself", file: file, line: line)
        XCTAssertTrue(element("legal-title-\(page)").isHittable, "The requested page is visible inside the app", file: file, line: line)
        tap("legal-done", file: file, line: line)
        waitUntil("the sheet is gone") { !self.element("legal-pages").exists }
    }

    private func readLegal(from row: String, title: String, names: [String], picture: String) {
        open(row, showing: "legal-title-terms")
        XCTAssertEqual(element("legal-title-terms").label, title)
        let draft = NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", "Draft.", "Borrador.")
        XCTAssertFalse(app.staticTexts.matching(draft).firstMatch.exists)
        capture("\(picture)-terms")
        let pages = element("legal-pages")
        pages.buttons[names[2]].tap()
        waitUntil("a tap on the name turns to support") { self.element("legal-title-support").isHittable }
        XCTAssertTrue(pages.buttons[names[2]].isSelected)
        XCTAssertEqual(element("legal-title-support").label, names[2])
        XCTAssertFalse(element("legal-title-privacy").exists && element("legal-title-privacy").isHittable, "Privacy cannot be visible with Support selected")
        capture("\(picture)-support")
        // Back like a page of a book, twice.
        app.swipeRight()
        waitUntil("a swipe turns back to the terms") { self.element("legal-title-terms").isHittable && pages.buttons[names[1]].isSelected }
        app.swipeRight()
        waitUntil("and to the privacy policy") { self.element("legal-title-privacy").isHittable && pages.buttons[names[0]].isSelected }
        XCTAssertFalse(element("legal-title-support").exists && element("legal-title-support").isHittable, "Support cannot be visible with Privacy selected")
        capture("\(picture)-privacy")
        tap("legal-done")
        waitUntil("the sheet is gone") { !self.element("legal-pages").exists }
    }

    // MARK: My account

    func testLookingAfterTheAccount() throws {
        let person = try Person("Olga Own", confirmed: false)
        let elsewhere = try XCTUnwrap(Person.post("/auth/signin", ["email": person.email, "password": person.password, "deviceLabel": "iPad"])["token"] as? String)
        launch(reset: true)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        openMyAccountAfterSigningIn()
        XCTAssertTrue(element("account-email").label.contains("Not confirmed"))
        capture("account-30-not-confirmed")
        tap("account-confirm-email", opening: "code-field")
        typeCode(try Mailbox.code(to: person.email, kind: "confirm"))
        waitUntil("the address is confirmed", timeout: 30) { self.element("account-email").exists && !self.element("account-email").label.contains("Not confirmed") }

        // Another address: a wrong password is said in place, and the code goes to the new one.
        let next = "new.\(person.email)"
        tap("account-change-email", opening: "new-email")
        type(next, into: "new-email")
        type("not-the-password", into: "new-email-password")
        tap("new-email-send")
        waitFor(element("new-email-password-problem"), "the wrong password", timeout: 20)
        type(person.password, into: "new-email-password")
        capture("account-31-change-email")
        tap("new-email-send", opening: "code-field")
        XCTAssertTrue(element("code-sent-to").label.contains(next))
        // iOS may offer to save the password used as proof. The field can report
        // keyboard focus underneath that prompt, so answer before typing the code.
        awaitPasswordPrompt()
        typeCode(try Mailbox.code(to: next, kind: "change"))
        waitUntil("the new address is shown", timeout: 30) { self.element("account-email").exists && self.element("account-email").label.contains(next) }
        XCTAssertTrue(try Person.signsIn(next, person.password))

        // A wrong password for the recovery code: said under the field, with the cursor still in it.
        open("my-recovery-code", showing: "recovery-code-password")
        type("not-the-password", into: "recovery-code-password")
        tap("recovery-code-make")
        waitFor(element("recovery-code-password-problem"), "the wrong password", timeout: 20)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertTrue(hasCursor("recovery-code-password"))
        capture("account-32-recovery-wrong-password")
        goBack()

        open("my-sign-ins", showing: "sign-in-current")
        waitFor(element("end-sign-in"), "a sign-in elsewhere", timeout: 20)
        capture("account-33-sign-ins")
        scroll(to: element("end-other-sign-ins"), "Sign out of other devices")
        tap("end-other-sign-ins")
        waitFor(app.buttons.matching(NSPredicate(format: "label == %@", "Sign out of other devices")).element(boundBy: 1), "the question", timeout: 15)
        capture("account-34-sign-out-others")
        confirmDialog("Sign out of other devices")
        waitFor(element("no-other-sign-ins"), "that nothing else is signed in", timeout: 30)
        XCTAssertFalse(try Person.isSignedIn(elsewhere))
        goBack()
        XCTAssertTrue(element("account-name").exists, "This device stays signed in")
        for page in ["privacy", "terms", "support"] { staysOpen("legal-\(page)", page: page) }
    }

    /// The current password is asked for, and a wrong one keeps the new one that was typed.
    func testChangingThePasswordEndsTheOtherSignIns() throws {
        let person = try Person("Chris Change", confirmed: false)
        launch(reset: true)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        openMyAccountAfterSigningIn()
        open("my-password", showing: "password-current")
        type("not-the-password", into: "password-current")
        type(newPassword, into: "password-new")
        tap("password-save")
        waitFor(element("password-problem"), "the wrong password", timeout: 20)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertEqual((element("password-new").value as? String)?.count, newPassword.count, "The new password is still there")
        type(person.password, into: "password-current")
        tap("password-save")
        awaitPasswordPrompt()
        waitFor(element("one-time-code"), "the new recovery code", timeout: 40)
        let done = app.buttons["code-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "The recovery sheet must close")
        waitFor(element("password-changed"), "that it is changed", timeout: 20)
        XCTAssertTrue(try Person.signsIn(person.email, newPassword))
        XCTAssertFalse(try Person.signsIn(person.email, person.password))
        XCTAssertFalse(try Person.isSignedIn(person.token), "The other sign-ins ended")
        let passwordPage = app.navigationBars["Change password"]
        XCTAssertTrue(passwordPage.exists)
        passwordPage.buttons.firstMatch.tap()
        XCTAssertTrue(passwordPage.waitForNonExistence(timeout: 10), "Back must leave Change password")
        XCTAssertTrue(app.navigationBars["My account"].exists)
        XCTAssertTrue(element("account-name").exists, "This device stays signed in")
    }

    func testAPinSaysWhatIsMissing() throws {
        let person = try Person("Pete Pin", confirmed: false)
        launch(reset: true)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        waitFor(app.tabBars.buttons["Setup"], "the restaurant", timeout: 60)
        openTab("Setup")
        open("my-account", showing: "account-name")
        open("my-pin", showing: "pin-field")
        tap("pin-save")
        waitFor(element("pin-problem"), "that a PIN is missing", timeout: 10)
        type("48271", into: "pin-field")
        tap("pin-save")
        waitUntil("the second one is asked for", timeout: 10) { self.element("pin-problem").exists && self.element("pin-problem").label.contains("again") }
        XCTAssertEqual(element("pin-field").label, "New PIN (4 to 8 digits)", "A filled field still says what it is for")
        checkpoints.append("A filled field without a label of its own is called “\(element("pin-again").label)”")
        capture("account-40-pin-missing")
        type("48271", into: "pin-again")
        tap("pin-save")
        waitFor(element("pin-saved"), "that it is saved", timeout: 30)
        capture("account-41-pin-saved")
        goBack()
        goBack()

        // The other page with a word under its Save: the picture shows the space between the two.
        scroll(to: element("more-settings"), "the restaurant's settings")
        tap("more-settings", opening: "save-settings")
        app.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'Increment'")).firstMatch.tap()
        tap("save-settings")
        waitFor(element("settings-saved"), "that the settings are saved", timeout: 30)
        capture("account-42-settings-saved")
    }

    // MARK: Deleting

    func testDeletingAnAccountClosesTheRestaurant() throws {
        let person = try Person("Dora Done", confirmed: false, restaurant: "Dora’s Diner")
        launch(reset: true)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        openMyAccountAfterSigningIn()
        open("delete-account", showing: "delete-intro")
        type(person.password, into: "delete-password")
        scroll(to: element("delete-submit"), "Delete account")
        tap("delete-submit")
        waitFor(element("delete-problem"), "that the restaurant is not decided", timeout: 10)
        capture("account-50-delete-undecided")
        tap("close-Dora’s Diner")
        capture("account-51-delete-close")
        scroll(to: element("delete-submit"), "Delete account")
        tap("delete-submit")
        waitFor(app.alerts.firstMatch, "the last question", timeout: 15)
        XCTAssertTrue(app.alerts.firstMatch.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Dora’s Diner")).firstMatch.exists)
        capture("account-52-delete-last-question")
        answerAlert("Cancel")
        XCTAssertTrue(try Person.signsIn(person.email, person.password), "Cancel deletes nothing")
        tap("delete-submit")
        answerAlert("Delete account")
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 60)
        XCTAssertTrue(element("access-notice").label.contains("deleted"))
        capture("account-53-deleted")
        XCTAssertFalse(try Person.signsIn(person.email, person.password))
        // Nothing of it comes back when Relay is opened again.
        app.terminate()
        launch(reset: false)
        waitForFirstScreen()
    }

    func testARestaurantIsHandedOverWithAnEmailedCode() throws {
        let person = try Person("Hanna Hand", restaurant: "Hanna’s")
        let manager = "mia\(Int(Date().timeIntervalSince1970))@fresh.example.test"
        try Person.post("/auth/invitations/redeem", ["code": person.invitation(name: "Mia Manager", email: manager, role: "manager"), "password": newPassword])
        launch(reset: true)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        openMyAccountAfterSigningIn()
        open("delete-account", showing: "delete-intro")
        tap("hand-over-Mia Manager")
        capture("account-55-hand-over")
        scroll(to: element("proof-by-email"), "a code by email")
        tap("proof-by-email", opening: "code-field")
        typeCode(try Mailbox.code(to: person.email, kind: "proof"))
        answerAlert("Delete account")
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 60)
        XCTAssertFalse(try Person.signsIn(person.email, person.password))
        let token = try Person.post("/auth/signin", ["email": manager, "password": newPassword])["token"] as? String
        let session = try HTTP.send("GET", "\(Person.api)/session", token: token) as? [String: Any]
        let business = try XCTUnwrap((session?["businesses"] as? [[String: Any]])?.first)
        XCTAssertEqual(business["role"] as? String, "owner", "Mia owns it now")
    }

    // MARK: Invitations

    func testAnInvitationKeepsWhatWasTypedWhenThePinIsMissing() throws {
        let owner = try Person("Ina Invite", confirmed: false)
        let code = try owner.invitation(name: "Carl Cook", email: "carl\(Int(Date().timeIntervalSince1970))@fresh.example.test", role: "kitchen")
        launch(reset: true)
        waitForFirstScreen()
        openInvitation(code)
        XCTAssertLessThan(element("invite-worked-before").frame.minY, element("invite-password").frame.minY, "The choice comes before the password it changes")
        toggleOn("invite-worked-before")
        XCTAssertEqual(element("invite-password").placeholderValue, "Password you already use")
        app.switches["invite-worked-before"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        waitUntil("a new password is chosen again", timeout: 10) { self.element("invite-password").placeholderValue == "Choose a password" }
        type("carl-cooks-2026", into: "invite-password")
        scroll(to: element("invite-submit"), "Accept invitation")
        tap("invite-submit")
        waitFor(element("invite-pin-problem"), "that this work needs a PIN", timeout: 30)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertEqual((element("invite-password").value as? String)?.count, "carl-cooks-2026".count, "The password is still there")
        type("4827", into: "invite-pin")
        tap("invite-pin-done")
        XCTAssertFalse(hasCursor("invite-pin"))
        scroll(to: element("invite-submit"), "Accept invitation")
        tap("invite-submit")
        waitFor(element("invitation-accepted"), "the invitation", timeout: 40)
    }
}

/// Face ID before Relay opens. A simulator has no face to show, so the app is told what its owner
/// answers (a development build only). The system's own window needs a real device.
final class AppLockTests: RelayUITestCase {
    private func launchLocked(_ answer: String, reset: Bool, after seconds: Int = 60) {
        app.launchEnvironment["RELAY_UI_OWNER_CHECK"] = answer
        app.launchEnvironment["RELAY_UI_LOCK_AFTER"] = "\(seconds)"
        launch(reset: reset)
    }

    func testRelayStaysCoveredUntilItsOwnerIsThere() throws {
        let person = try Person("Lara Lock", confirmed: false)
        launchLocked("yes", reset: true, after: 2)
        waitForFirstScreen()
        signIn(email: person.email, password: person.password)
        waitFor(app.tabBars.buttons["Setup"], "the restaurant", timeout: 60)
        openMyAccount()
        // Clear of the tab bar, which floats over the end of the list.
        app.swipeUp()
        toggleOn("app-lock")
        // On a device whose only check is the passcode, the words do not offer the passcode twice.
        if app.switches["Ask for the passcode"].exists {
            XCTAssertTrue(app.staticTexts["When you open Relay, and when you come back after a minute."].exists)
        }
        capture("lock-01-on")

        // Away for longer than the limit: covered, and asked for again.
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 4)
        app.activate()
        waitFor(element("app-lock"), "My account, where it was left", timeout: 30)
        waitUntil("the cover is gone", timeout: 10) { self.app.switches["app-lock"].firstMatch.isHittable }

        // Opened anew, and the first check is given up: nothing is shown until the button is used.
        app.terminate()
        launchLocked("no-then-yes", reset: false)
        waitFor(element("lock-unlock"), "the locked screen", timeout: 90)
        Thread.sleep(forTimeInterval: 2)
        XCTAssertTrue(element("lock-unlock").exists, "It waits after a check that was given up")
        XCTAssertFalse(app.tabBars.buttons["Setup"].isHittable, "Nothing behind it can be reached")
        capture("lock-02-locked")
        tap("lock-unlock")
        waitUntil("Relay is open", timeout: 30) { !self.element("lock-unlock").exists && self.app.tabBars.buttons["Setup"].isHittable }

        // The way out is always there, and takes the choice with it.
        app.terminate()
        launchLocked("no-then-yes", reset: false)
        waitFor(element("lock-sign-out"), "the locked screen", timeout: 90)
        Thread.sleep(forTimeInterval: 1)
        tap("lock-sign-out")
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 40)
        XCTAssertFalse(element("lock-unlock").exists)
        app.terminate()
        launchLocked("yes", reset: false)
        waitForFirstScreen()
    }
}

/// A shared kitchen device: who is who, and that a PIN opens the screen and does nothing else.
final class SharedDeviceTests: RelayUITestCase {
    func testAPinOpensTheBoardAndTouchesNoTicket() throws {
        let api = try OwnerAPI()
        let ticket = String(format: "5%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "3", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }
        // Two people with one name, and different work.
        let stamp = Int(Date().timeIntervalSince1970)
        for (role, pin) in [("kitchen", "482716"), ("expediter", "739264")] {
            let receipt = try api.command("access.invite", ["displayName": "Sam Same", "email": "sam.\(role)\(stamp)@fresh.example.test", "role": role])
            let code = try XCTUnwrap(((receipt["result"] as? [String: Any])?["shownOnce"] as? [String: Any])?["code"] as? String)
            try Person.post("/auth/invitations/redeem", ["code": code, "password": "sam-same-2026", "pin": pin])
        }
        let grill = try XCTUnwrap(api.stations()["Grill"])
        let before = try api.task(orderReference: ticket, station: "Grill")

        launch(reset: true)
        waitForFirstScreen()
        pair(code: try api.pairingCode(label: "Shared \(ticket)", mode: "station", stationIds: [grill]))
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        let gary = element("staff-\(Fixtures.grill.name)").label
        XCTAssertTrue(gary.contains(Fixtures.grill.name) && gary.contains("Cook"), "The name and the work are read together, saw “\(gary)”")
        let same = app.buttons.matching(identifier: "staff-Sam Same")
        capture("shared-01-who-is-working")
        if same.count > 1 { XCTAssertEqual(Set(same.allElementsBoundByIndex.map(\.label)).count, same.count, "Two people with one name can be told apart") }
        press(same.firstMatch)
        waitFor(element("unlock-person"), "whose PIN it is", timeout: 20)
        capture("shared-02-whose-pin")
        tap("unlock-other")

        unlock(Fixtures.grill)
        reveal("ticket-\(ticket)", "the ticket on the station screen", timeout: 60)
        capture("shared-03-board")
        XCTAssertEqual(element("who-is-here").label, "Grill, \(Fixtures.grill.name)", "The board says who is acting")
        Thread.sleep(forTimeInterval: 2)
        let after = try api.task(orderReference: ticket, station: "Grill")
        XCTAssertEqual(after["status"] as? String, before["status"] as? String, "Unlocking starts nothing")

        // Locked, the tickets are gone at once.
        tap("lock-device")
        waitUntil("the tickets are gone", timeout: 5) { !self.element("ticket-\(ticket)").exists }
    }
}

/// The same screens as they look: Spanish, dark, the largest text, and a small iPhone. They are read as
/// screenshots; the test makes sure that each one is reached and that its button is in reach.
final class AccountLooksTests: RelayUITestCase {
    private let spanish = ["-AppleLanguages", "(es)", "-AppleLocale", "es_MX"]
    private let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

    func testPlain() throws { try walk("plain", []) }

    func testSpanish() throws {
        let email = try walk("es", spanish)
        let subject = try Mailbox.messages(to: email).first { $0["kind"] as? String == "signin" }?["subject"] as? String
        XCTAssertEqual(subject, "Tu código para entrar a Relay", "Messages come in the language of the phone")
    }

    func testDarkWithTheLargestText() throws {
        // The runner has switched the simulator to dark already (simctl); this covers a run without it.
        XCUIDevice.shared.appearance = .dark
        addTeardownBlock { XCUIDevice.shared.appearance = .light }
        try walk("large", largest)
    }

    @discardableResult
    private func walk(_ name: String, _ arguments: [String]) throws -> String {
        let person = try Person("Lena Look", confirmed: true, restaurant: "Look Lunch")
        launch(reset: true, extraArguments: arguments)
        // At the largest text the button is below the fold, and not built yet.
        waitForFirstScreen("signin-email")
        capture("looks-\(name)-01-sign-in")
        scroll(to: element("signin-submit"), "Sign in")
        capture("looks-\(name)-02-sign-in-button")
        open("go-forgot-password", showing: "go-password-email")
        capture("looks-\(name)-03-forgot")
        scroll(to: element("recovery-code-lost"), "without the code")
        app.swipeUp()
        capture("looks-\(name)-04-forgot-lost")
        goBack()
        open("go-code", showing: "any-code")
        if name != "es" {
            XCTAssertTrue(app.staticTexts["Your owner or manager has it: for this kitchen screen, for joining the team, or for a new password."].exists, "Who gives the code")
        }
        capture("looks-\(name)-05-code")
        goBack()
        openInvitation(try Person("Lou Look", confirmed: false).invitation(name: "Ivy Look", email: "ivy\(Int(Date().timeIntervalSince1970))@fresh.example.test", role: "kitchen"))
        capture("looks-\(name)-05-invitation")
        app.swipeUp()
        capture("looks-\(name)-06-invitation-end")
        goBack()
        goBack()
        // Back from a row further down, where the list was left.
        scroll(to: element("go-email-code"), "Email me a code", direction: .down)
        tap("go-email-code", opening: "code-email")
        type(person.email, into: "code-email")
        capture("looks-\(name)-07-ask-for-code")
        scroll(to: element("code-send"), "Send code")
        tap("code-send", opening: "code-field")
        XCTAssertTrue(element("code-field").isHittable, "The field is in sight above the keyboard, whatever the text size")
        capture("looks-\(name)-08-code")
        typeCode(try Mailbox.code(to: person.email, kind: "signin"))
        // By its name: while the screen comes in, the bar can count its buttons twice.
        let setup = arguments == spanish ? "Ajustes" : "Setup"
        waitFor(app.tabBars.buttons[setup], "the restaurant", timeout: 60)
        openTab(setup)
        capture("looks-\(name)-09-setup")
        open("my-account", showing: "account-name")
        capture("looks-\(name)-10-my-account")
        app.swipeUp()
        capture("looks-\(name)-11-my-account-end")
        open("my-recovery-code", showing: "recovery-code-hint")
        capture("looks-\(name)-12-recovery-code")
        goBack()
        open("my-sign-ins", showing: "sign-in-current")
        capture("looks-\(name)-13-sign-ins")
        goBack()
        open("delete-account", showing: "delete-intro")
        capture("looks-\(name)-14-delete")
        app.swipeUp()
        capture("looks-\(name)-15-delete-end")
        return person.email
    }
}

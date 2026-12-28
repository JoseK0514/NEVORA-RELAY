import XCTest

/// An owner saves the recovery code that comes with the account, makes another one, signs out, and
/// gets back in with it after forgetting the password.
final class RecoveryCodeTests: RelayUITestCase {
    private let code = "one-time-code"

    func testAnOwnerWhoForgotThePasswordGetsBackIn() throws {
        let stamp = Int(Date().timeIntervalSince1970)
        let email = "forgot\(stamp)@fresh.example.test"
        let password = "fresh-kitchen-2026"
        let newPassword = "another-kitchen-2026"

        launch(reset: true)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        tap("go-signup", opening: "signup-name")
        type("Fran Forgot", into: "signup-name")
        type(email, into: "signup-email")
        type(password, into: "signup-password")
        tap("signup-submit")
        let first = shownCode()
        expectTarget("share-recovery-code")
        capture("recovery-01-save")
        tap("recovery-saved")
        type("Forgot Fork \(stamp)", into: "business-name", timeout: 40)
        type("Main kitchen", into: "location-name")
        tap("create-restaurant")

        // A new code takes the password, and the one before stops working.
        openTab("Setup")
        scroll(to: element("my-account"), "My account")
        tap("my-account", opening: "account-name")
        scroll(to: element("my-recovery-code"), "Recovery code")
        tap("my-recovery-code", opening: "recovery-code-password")
        capture("recovery-02-setup")
        type(password, into: "recovery-code-password")
        tap("recovery-code-make")
        let second = shownCode()
        capture("recovery-03-new-code")
        XCTAssertNotEqual(first, second)
        tap("code-done")
        waitUntil("the code closes", timeout: 20) { !self.element("one-time-code").exists }
        goBack()
        scroll(to: element("sign-out"), "Sign out")
        tap("sign-out")
        confirmDialog("Sign out")

        waitFor(element("signin-submit"), "the sign-in screen", timeout: 40)
        capture("recovery-04-sign-in")
        scroll(to: element("go-forgot-password"), "Forgot password?")
        tap("go-forgot-password", opening: "go-recovery-code")
        tap("go-recovery-code", opening: "recover-email")
        type(email, into: "recover-email")
        type(second, into: "recover-code")
        type(newPassword, into: "recover-password")
        capture("recovery-05-use")
        tap("recover-submit")
        awaitPasswordPrompt()
        let third = shownCode()
        XCTAssertNotEqual(second, third, "The next code is shown to save")
        capture("recovery-06-next-code")
        tap("recovery-saved")
        waitFor(element("overview-setup"), "the restaurant again", timeout: 60)

        XCTAssertNoThrow(try OwnerAPI(email: email, password: newPassword), "The new password signs in")
        XCTAssertThrowsError(try OwnerAPI(email: email, password: password), "The forgotten one does not")
    }

    /// The code as it is read out: "Code A B C - D ...".
    private func shownCode() -> String {
        let label = waitFor(element(code), "the recovery code", timeout: 60).label
        let text = label.replacingOccurrences(of: "Code ", with: "").replacingOccurrences(of: " ", with: "")
        XCTAssertEqual(text.count, 19, "Four groups of four, saw “\(label)”")
        return text
    }
}

import XCTest

/// The mailbox of the local stack. No message leaves the machine: this is where they all end up.
enum Mailbox {
    static let base: String = {
        var parts = URLComponents(string: TestEnvironment.apiBase)!
        parts.port = (parts.port ?? 4310) + 3
        return parts.string!
    }()

    static func messages(to email: String) throws -> [[String: Any]] {
        let address = email.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return ((try HTTP.send("GET", "\(base)/messages?to=\(address)") as? [String: Any])?["messages"] as? [[String: Any]]) ?? []
    }

    /// The newest code of one kind (signin, reset, signup, confirm, change or proof), once it has come.
    static func code(to email: String, kind: String, not earlier: String? = nil, file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if let code = try messages(to: email).first(where: { $0["kind"] as? String == kind })?["code"] as? String, code != earlier { return code }
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTFail("No \(kind) message came to \(email)", file: file, line: line)
        return ""
    }
}

/// A made-up person with an account of their own, made over HTTP, so that no test changes the shared fixtures.
final class Person {
    static let api = TestEnvironment.apiBase + "/api/v1"
    let name: String
    let email: String
    let password: String
    private(set) var token = ""
    private(set) var locationId = ""

    /// An owner. `restaurant` nil: an account and nothing else.
    init(_ name: String, confirmed: Bool = true, restaurant: String? = "Test Table") throws {
        self.name = name
        let word = name.lowercased().split(separator: " ")[0]
        email = "\(word)\(Int(Date().timeIntervalSince1970 * 10))@fresh.example.test"
        password = "fresh-kitchen-2026"
        token = try Self.post("/auth/signup", ["displayName": name, "email": email, "password": password])["token"] as? String ?? ""
        if confirmed {
            let asked = try post("/auth/email/confirm")
            try post("/auth/email/confirm/use", ["challengeId": asked["challengeId"] as? String ?? "", "code": Mailbox.code(to: email, kind: "confirm")])
        }
        if let restaurant {
            try post("/businesses", ["businessName": restaurant, "locationName": "Main kitchen", "timezone": "America/New_York"])
            let session = try HTTP.send("GET", "\(Self.api)/session", token: token) as? [String: Any]
            let business = (session?["businesses"] as? [[String: Any]])?.first
            locationId = ((business?["locations"] as? [[String: Any]])?.first?["id"] as? String) ?? ""
        }
    }

    @discardableResult
    static func post(_ path: String, _ body: [String: Any] = [:], token: String? = nil) throws -> [String: Any] {
        (try HTTP.send("POST", api + path, token: token, body: body) as? [String: Any]) ?? [:]
    }

    @discardableResult
    func post(_ path: String, _ body: [String: Any] = [:]) throws -> [String: Any] { try Self.post(path, body, token: token) }

    /// Invites somebody to this person's restaurant and gives the code to hand over.
    func invitation(name: String, email: String, role: String) throws -> String {
        let receipt = try post("/locations/\(locationId)/commands", [
            "commandId": UUID().uuidString.lowercased(), "type": "access.invite", "payload": ["displayName": name, "email": email, "role": role],
        ])
        return try XCTUnwrap(((receipt["result"] as? [String: Any])?["shownOnce"] as? [String: Any])?["code"] as? String, "No invitation code")
    }

    /// Whether an email and password sign in. A server that does not answer fails the test instead.
    static func signsIn(_ email: String, _ password: String) throws -> Bool {
        do {
            try post("/auth/signin", ["email": email, "password": password])
            return true
        } catch let failure as HTTPFailure where failure.status == 401 {
            return false
        }
    }

    static func isSignedIn(_ token: String) throws -> Bool {
        do {
            _ = try HTTP.send("GET", "\(api)/session", token: token)
            return true
        } catch let failure as HTTPFailure where failure.status == 401 {
            return false
        }
    }

    static func signIns(_ token: String) throws -> [[String: Any]] {
        ((try HTTP.send("GET", "\(api)/auth/sessions", token: token) as? [String: Any])?["sessions"] as? [[String: Any]]) ?? []
    }
}

extension RelayUITestCase {
    /// The six digits go off by themselves, and the field may be gone or empty again right after.
    func typeCode(_ code: String, file: StaticString = #filePath, line: UInt = #line) {
        let field = waitFor(element("code-field"), "the field for the code", file: file, line: line)
        waitUntil("the code field has the cursor", timeout: 10, file: file, line: line) {
            if field.value(forKey: "hasKeyboardFocus") as? Bool == true { return true }
            if field.isHittable { field.tap() }
            return false
        }
        field.typeText(code)
    }

    /// Another code than this one, of the same length.
    func wrong(_ code: String) -> String { code == "000000" ? "111111" : "000000" }

    func openMyAccount(file: StaticString = #filePath, line: UInt = #line) {
        openTab("Setup", file: file, line: line)
        scroll(to: element("my-account"), "My account", file: file, line: line)
        tap("my-account", opening: "account-name", file: file, line: line)
    }

    /// Opens a row of a list that may be below the fold.
    func open(_ identifier: String, showing next: String, file: StaticString = #filePath, line: UInt = #line) {
        scroll(to: element(identifier), identifier, file: file, line: line)
        tap(identifier, opening: next, file: file, line: line)
    }

    func hasCursor(_ identifier: String) -> Bool { element(identifier).value(forKey: "hasKeyboardFocus") as? Bool == true }

    /// Answers the last question of something that cannot be taken back.
    func answerAlert(_ button: String, file: StaticString = #filePath, line: UInt = #line) {
        let alert = waitFor(app.alerts.firstMatch, "the last question", timeout: 15, file: file, line: line)
        alert.buttons[button].tap()
    }
}

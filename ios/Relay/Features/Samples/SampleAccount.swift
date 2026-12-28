#if RELAY_SAMPLES || DEBUG
import Foundation

/// Only the signed-out form knows about the picker. Both choices sign in as
/// ordinary owners. The server supplies all permissions, locations and orders.
enum SampleAccount: String, CaseIterable, Identifiable {
    case empty, orders
    var id: Self { self }

    static var unavailable: String { practice("This account is unavailable. Choose another account.") }
    static var reminder: String { practice("Changes are saved in this trial account. Use fictional information only.") }
    static var pickerTitle: String { practice("Choose an account") }

    var title: String {
        switch self {
        case .empty: practice("Empty kitchen")
        case .orders: practice("Lunch at Sol Café")
        }
    }

    var detail: String {
        switch self {
        case .empty: practice("Set up a new restaurant from the beginning.")
        case .orders: practice("Explore a restaurant with a few orders and ingredients.")
        }
    }

    struct Login: Decodable, Sendable {
        let email: String
        let password: String
    }

    static func decode(_ text: String) -> [String: Login]? {
        guard let logins = try? JSONDecoder().decode([String: Login].self, from: Data(text.utf8)),
              logins.count == allCases.count else { return nil }
        for account in allCases {
            let prefix = account == .empty ? "empty." : "lunch."
            guard let login = logins[account.rawValue], (20...200).contains(login.password.count),
                  login.email.hasPrefix(prefix), login.email.hasSuffix("@relay.example.test"),
                  login.email.wholeMatch(of: #/[a-z]+\.[a-z0-9-]+@relay\.example\.test/#) != nil else { return nil }
        }
        return logins
    }

    /// Only a privately provisioned device gets the picker. A missing or
    /// malformed pair leaves the normal email and password form available.
    static let logins: [String: Login]? = {
        #if RELAY_SAMPLES
        guard AppConfig.apiBaseURL?.absoluteString == "https://relay-acceptance-api.onrender.com" else { return nil }
        let key = "acceptance-owner-pair"
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("relay-owners.json")
        if let text = try? String(contentsOf: file, encoding: .utf8) {
            defer { try? FileManager.default.removeItem(at: file) }
            if decode(text) != nil { Keychain.set(text, for: key) }
        }
        return Keychain.get(key).flatMap(decode)
        #else
        guard AppConfig.isUITesting, ProcessInfo.processInfo.arguments.contains("-relay-samples"),
              AppConfig.apiBaseURL?.host == "127.0.0.1",
              let text = ProcessInfo.processInfo.environment["RELAY_TEST_OWNERS"] else { return nil }
        return decode(text)
        #endif
    }()

    func login(for meta: ServerMeta?) -> Login? {
        guard let meta, meta.environment.synthetic, !meta.provider.real else { return nil }
        #if RELAY_SAMPLES
        guard meta.environment.name == "acceptance", !meta.developmentControls else { return nil }
        #else
        guard meta.environment.name == "development" else { return nil }
        #endif
        return Self.logins?[rawValue]
    }
}

func practice(_ key: String.LocalizationValue) -> String {
    String(localized: key, table: "Practice")
}
#endif

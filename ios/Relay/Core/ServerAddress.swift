import Foundation

/// The addresses a build was made with. A build that was never given one has none: it says that it is
/// not connected, or leaves the link out, and nobody guesses.
enum ServerAddress {
    /// A public HTTPS address, or nothing. Names that only mean something on one machine or one network,
    /// and the names reserved for examples, are what a build carries when its configuration was forgotten.
    static func published(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value.trimmingCharacters(in: .whitespaces)),
              url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              let host = url.host?.lowercased(), host.contains(".") else { return nil }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard let last = labels.last, last.count >= 2, last.contains(where: \.isLetter), !labels.contains("") else { return nil }
        guard !["invalid", "local", "localhost", "test", "example", "internal", "lan", "home"].contains(String(last)),
              !["example.com", "example.org", "example.net"].contains(where: { host == $0 || host.hasSuffix("." + $0) }) else { return nil }
        return url
    }

    /// The public pages about the app, where this build has them.
    static var privacyPolicy: URL? { published(Bundle.main.object(forInfoDictionaryKey: "RelayPrivacyURL") as? String) }
    static var support: URL? { published(Bundle.main.object(forInfoDictionaryKey: "RelaySupportURL") as? String) }
}

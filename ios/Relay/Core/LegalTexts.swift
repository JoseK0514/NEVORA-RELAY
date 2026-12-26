import Foundation

/// The privacy policy, the terms and the support page. They are written once, in legal/content.mjs, for
/// the app and for the public pages; Legal.json is made from there and never edited by hand.
struct LegalTexts: Decodable, Equatable {
    struct Run: Decodable, Equatable {
        let text: String
        var bold: Bool?
        /// A decision that is still open.
        var open: Bool?
        var mail: String?
    }

    struct Block: Decodable, Equatable {
        enum Kind: String, Decodable { case text, item, step }
        let kind: Kind
        var number: Int?
        let runs: [Run]
    }

    struct Section: Decodable, Equatable, Identifiable {
        let id: String
        let heading: String
        let blocks: [Block]
    }

    struct Text: Decodable, Equatable {
        let title: String
        let intro: String
        let sections: [Section]
    }

    struct Page: Decodable, Equatable {
        let id: LegalPage
        let en: Text
        let es: Text
    }

    /// The day the texts were approved. Nil: a draft, which only a development build shows.
    let approved: String?
    let written: String
    let pages: [Page]

    func text(_ page: LegalPage, spanish: Bool) -> Text? {
        pages.first { $0.id == page }.map { spanish ? $0.es : $0.en }
    }

    /// The day this version is from. It is a day and not a moment, so it is the same everywhere.
    var day: Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: approved ?? written)
    }

    static func read(_ data: Data) -> LegalTexts? { try? JSONDecoder().decode(LegalTexts.self, from: data) }

    /// What this build may show: approved texts, or the draft while developing.
    static let shown: LegalTexts? = {
        guard let file = Bundle.main.url(forResource: "Legal", withExtension: "json"), let data = try? Data(contentsOf: file), let texts = read(data) else { return nil }
        #if DEBUG
        return texts
        #else
        return texts.approved == nil ? nil : texts
        #endif
    }()
}

enum LegalPage: String, Decodable, CaseIterable, Identifiable {
    case privacy, terms, support
    var id: String { rawValue }
}

import Foundation

/// The app and the published pages use the same generated notices for each distribution.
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

    /// The day the texts were approved. A missing date keeps the notices hidden.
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

    static func approvedTexts(_ data: Data) -> LegalTexts? {
        guard let texts = read(data), texts.approved != nil, texts.day != nil else { return nil }
        for page in texts.pages {
            for section in page.en.sections + page.es.sections {
                if section.blocks.contains(where: { $0.runs.contains(where: { $0.open == true }) }) { return nil }
            }
        }
        return texts
    }

    static let shown: LegalTexts? = {
        guard let file = Bundle.main.url(forResource: "Legal", withExtension: "json"),
              let data = try? Data(contentsOf: file) else { return nil }
        return approvedTexts(data)
    }()
}

enum LegalPage: String, Decodable, CaseIterable, Identifiable {
    case privacy, terms, support
    var id: String { rawValue }
}

import Foundation
import Testing
@testable import Relay

struct LegalTextsTests {
    private static func file() throws -> Data {
        // In the app on a simulator, and beside the sources in the Swift package.
        if let url = Bundle.main.url(forResource: "Legal", withExtension: "json") { return try Data(contentsOf: url) }
        let here = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
        return try Data(contentsOf: here.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Relay/Resources/Legal.json"))
    }

    @Test func threePagesInTwoLanguagesWithTheSameParts() throws {
        let texts = try #require(LegalTexts.read(try Self.file()))
        #expect(texts.pages.map(\.id) == LegalPage.allCases)
        #expect(texts.day != nil)
        for page in LegalPage.allCases {
            let en = try #require(texts.text(page, spanish: false)), es = try #require(texts.text(page, spanish: true))
            #expect(en.sections.map(\.id) == es.sections.map(\.id))
            #expect(en.title != es.title)
            #expect(!en.sections.isEmpty && en.sections.allSatisfy { !$0.blocks.isEmpty })
        }
    }

    @Test func anApprovedTextHasNothingOpen() throws {
        let texts = try #require(LegalTexts.read(try Self.file()))
        let open = texts.pages.flatMap { $0.en.sections + $0.es.sections }.flatMap(\.blocks).flatMap(\.runs).filter { $0.open == true }
        #expect((texts.approved == nil) || open.isEmpty)
    }

    @Test func theTextsNameWhoToWriteTo() throws {
        let texts = try #require(LegalTexts.read(try Self.file()))
        for page in texts.pages {
            for text in [page.en, page.es] {
                #expect(text.sections.flatMap(\.blocks).flatMap(\.runs).contains { $0.mail == "support@thevelani.com" })
            }
        }
    }
}

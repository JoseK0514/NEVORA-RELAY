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

    @Test func draftsAndUnresolvedDecisionsStayOutOfTheApp() throws {
        var document = try #require(JSONSerialization.jsonObject(with: Self.file()) as? [String: Any])
        func visible() throws -> Bool {
            let data = try JSONSerialization.data(withJSONObject: document)
            return LegalTexts.approvedTexts(data) != nil
        }

        document["approved"] = NSNull()
        #expect(try !visible())
        document["approved"] = ""
        #expect(try !visible())

        let text: [String: Any] = ["title": "Test", "intro": "", "sections": [
            ["id": "a", "heading": "Heading", "blocks": [["kind": "text", "runs": [["text": "Text", "open": true]]]]]
        ]]
        document["approved"] = "2026-12-27"
        document["pages"] = [["id": "privacy", "en": text, "es": text]]
        let open = try JSONSerialization.data(withJSONObject: document)
        #expect(LegalTexts.read(open) != nil)
        #expect(try !visible())
    }

    #if !SWIFT_PACKAGE && DEBUG
    @Test func theDemoShowsApprovedTrialNoticesInBothLanguages() throws {
        let texts = try #require(LegalTexts.shown)
        #expect(texts.approved == "2026-12-27")
        #expect(texts.text(.terms, spanish: false)?.intro == "This free internal test is for invited adult testers only.")
        #expect(texts.text(.terms, spanish: true)?.intro == "Esta prueba interna gratuita es solo para adultos invitados.")
    }
    #endif

    @Test func theTextsNameWhoToWriteTo() throws {
        let texts = try #require(LegalTexts.read(try Self.file()))
        for page in texts.pages {
            for text in [page.en, page.es] {
                #expect(text.sections.flatMap(\.blocks).flatMap(\.runs).contains { $0.mail == "support@thevelani.com" })
            }
        }
    }
}

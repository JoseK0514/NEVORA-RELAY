import XCTest

/// Every owner and manager screen with Spanish as the device language.
///
/// The test knows every English sentence of the app: they are the keys of the string catalog. On each
/// screen it reads all the words there are, seen or not, and fails for one that is still in English.
/// Names, notes and reasons that people typed are not in the catalog, so they are left alone. The test
/// restaurant's own location is named like the practice kitchen, whose name is in it.
final class OwnerSpanishTests: RelayUITestCase {
    private let spanish = ["-AppleLanguages", "(es)", "-AppleLocale", "es_PR"]
    private static let typedNames: Set<String> = ["Main kitchen"]
    private var leftInEnglish: [String] = []
    private lazy var english = Self.sentences()

    override func setUp() {
        super.setUp()
        // One screen with a word in English must not hide the others.
        continueAfterFailure = true
    }

    func testTheOwnerReadsSpanishEverywhere() throws {
        XCTAssertGreaterThan(english.whole.count + english.filled.count, 900, "The catalog was read")
        let api = try OwnerAPI()
        let ticket = String(format: "5%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "7", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": [["id": "mod_cheese"]]]])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }

        launch(reset: true, extraArguments: spanish)
        waitForFirstScreen()
        signIn()
        waitFor(element("today-completed"), "Today", timeout: 60)
        read("today")
        for (id, name) in [("today-average", "times"), ("today-completed", "orders"), ("today-remakes", "remakes"), ("today-report", "day")] {
            open(id, name)
            if name == "orders" {
                reveal("order-\(ticket)", "the order")
                tap("order-\(ticket)")
                waitFor(app.navigationBars["#\(ticket)"], "the order", timeout: 30)
                read("order")
                goBack()
            }
            goBack()
            waitFor(element("today-completed"), "Today again", timeout: 20)
        }

        openTab("Inventario")
        waitFor(element("ingredient-Ground beef"), "the inventory", timeout: 40)
        read("inventory")
        tap("ingredient-Ground beef", opening: "stock-on-hand")
        read("ingredient")
        for (action, name) in [("action-receive", "receive"), ("action-count", "count")] {
            scroll(to: element(action), action)
            tap(action, opening: "sheet-confirm")
            read(name)
            waitFor(app.buttons["Cancelar"].firstMatch, "Cancelar").tap()
            waitUntil("the sheet is gone") { !self.element("sheet-confirm").exists }
        }
        scroll(to: element("ingredient-details"), "the details")
        tap("ingredient-details", opening: "action-threshold")
        read("ingredient-details")
        goBack()
        goBack()

        openTab("Ajustes")
        waitFor(element("more-team"), "Ajustes", timeout: 30)
        read("setup")
        // Each row, and under it the pages it leads to.
        let rows: [(row: String, pages: [String])] = [
            ("more-menu", ["menu-stations", "menu-all-recipes"]), ("more-team", []), ("more-settings", ["more-integration", "add-location"]), ("my-account", ["my-pin"]),
            ("more-more", ["more-setup", "more-exceptions", "more-recovery", "more-audit", "more-export", "more-support"]),
        ]
        for (row, pages) in rows {
            open(row, row)
            for page in pages {
                open(page, page)
                goBack()
                waitUntil("\(row) again", timeout: 20) { self.element(page).exists }
            }
            goBack()
            waitUntil("Ajustes again") { self.app.navigationBars["Ajustes"].exists }
        }
        openTab("Cocina")
        open("kitchen-now", "right-now")
        goBack()

        let attachment = XCTAttachment(string: leftInEnglish.isEmpty ? "Nothing" : leftInEnglish.joined(separator: "\n"))
        attachment.name = "left-in-english"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertEqual(leftInEnglish, [], "Still in English:\n\(leftInEnglish.joined(separator: "\n"))")
    }

    private func open(_ identifier: String, _ name: String) {
        scroll(to: element(identifier), identifier)
        let title = app.navigationBars.firstMatch.identifier
        tap(identifier)
        waitUntil("\(name) opens", timeout: 30) { self.app.navigationBars.firstMatch.identifier != title }
        // What the screen loads takes the place of its skeleton.
        Thread.sleep(forTimeInterval: 2)
        read(name)
    }

    /// Reads a screen from top to bottom.
    private func read(_ screen: String) {
        capture("es-owner-\(screen)")
        var seen: Set<String> = []
        for page in 0 ..< 5 {
            let words = (try? app.snapshot()).map(Self.words) ?? []
            if page > 0, words.isSubset(of: seen) { break }
            seen.formUnion(words)
            app.swipeUp()
            if page == 0 { capture("es-owner-\(screen)-2") }
        }
        // An amount is a number with its unit, so it is no sentence of the catalog: "29 each".
        for word in seen.sorted() where word.range(of: #"\d each\b"#, options: .regularExpression) != nil { leftInEnglish.append("\(screen): \(word)") }
        for word in seen.subtracting(Self.typedNames).sorted() where english.says(word) { leftInEnglish.append("\(screen): \(word)") }
        for _ in 0 ..< 5 { app.swipeDown(velocity: .fast) }
    }

    private static func words(_ element: XCUIElementSnapshot) -> Set<String> {
        var all = Set([element.label, element.title, element.placeholderValue ?? "", element.value as? String ?? ""].filter { !$0.isEmpty })
        for child in element.children { all.formUnion(words(child)) }
        return all
    }

    private struct English {
        var whole: Set<String> = []
        var filled: [NSRegularExpression] = []

        func says(_ word: String) -> Bool {
            whole.contains(word) || filled.contains { $0.firstMatch(in: word, range: NSRange(word.startIndex..., in: word)) != nil }
        }
    }

    /// The English sentences whose Spanish is different, from the catalog in the source folder.
    private static func sentences(file: String = #filePath) -> English {
        let catalog = URL(fileURLWithPath: file).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Relay/Resources/Localizable.xcstrings")
        guard let data = try? Data(contentsOf: catalog), let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let strings = json["strings"] as? [String: [String: Any]] else { return English() }
        // The names of the sample restaurant's stations and dishes, and of the sample POS, are the same words as some keys.
        let names: Set = ["Simulated POS", "Grill", "Fryer", "Prep", "Pickup", "Salads", "Assembly"]
        var english = English()
        for (key, entry) in strings where !names.contains(key) {
            let es = ((entry["localizations"] as? [String: Any])?["es"] as? [String: Any])?["stringUnit"] as? [String: Any]
            guard let value = es?["value"] as? String, value != key else { continue }
            if !key.contains("%") { english.whole.insert(key); continue }
            let parts = key.replacingOccurrences(of: "%(?:\\d+\\$)?(?:lld|@|d)", with: "\u{0}", options: .regularExpression).components(separatedBy: "\u{0}")
            // A sentence of one short word around a name says too little to be told apart.
            guard parts.joined().filter(\.isLetter).count >= 6 else { continue }
            let pattern = "^" + parts.map(NSRegularExpression.escapedPattern(for:)).joined(separator: ".+") + "$"
            if let expression = try? NSRegularExpression(pattern: pattern) { english.filled.append(expression) }
        }
        return english
    }
}

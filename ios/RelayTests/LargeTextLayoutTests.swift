import SwiftUI
import UIKit
import Vision
import XCTest
@testable import Relay

/// Draws the real tickets and buttons at the widths a phone and a tablet give them, from the ordinary
/// text size to the largest, and reads the words back from the picture. A cook has to see which portion
/// a button is for; that a button has a spoken name says nothing about it.
///
/// It runs in the language of the test run: the build job runs it in English and again in Spanish.
/// Every picture is kept with the test.
@MainActor
final class LargeTextLayoutTests: XCTestCase {
    /// An iPhone's column, a tablet's narrowest, and its usual one.
    private let widths: [CGFloat] = [330, 350, 385]
    private let sizes: [DynamicTypeSize] = [.large, .xxxLarge, .accessibility1, .accessibility3, .accessibility5]

    func testSheetTitlesFitBesideLongActions() throws {
        for (key, title, confirm) in [("connect", String(localized: "Connect POS"), String(localized: "Connect")),
                                     ("pair", String(localized: "Pair a device"), String(localized: "Create code"))] {
            let form = FormSheet(title: title, confirmTitle: confirm, runner: ActionRunner(), confirm: { false }) {
                TextField("Name", text: .constant(""))
            }
            for size in [DynamicTypeSize.large, .accessibility5] {
                let image = try draw(form.frame(height: 620), width: 375, size: size, name: "sheet-\(key)-\(size)")
                let words = try read(image)
                for word in title.split(separator: " ") where word.count >= 3 {
                    XCTAssertTrue(words.has(String(word)), "Missing \(word) in \(words)")
                }
                XCTAssertFalse(words.isCutOff, "Truncated sheet: \(words)")
            }
        }
    }

    // MARK: Station tickets

    func testEveryPortionShowsItsNumberAndNoWordIsBroken() throws {
        for size in sizes {
            for width in widths {
                for undo in [true, false] {
                    let ticket = try order([1, 2, 10], state: "preparing", undo: undo)
                    let name = "ticket-\(size)-\(Int(width))\(undo ? "-undo" : "")"
                    let words = try read(draw(station(ticket, open: true), width: width, size: size, name: name))
                    for number in [1, 2, 10] { XCTAssertTrue(words.has(String(localized: "Portion \(number)")), "\(name): portion \(number) can be read, saw \(words)") }
                    XCTAssertTrue(words.has(String(localized: "Ready"), times: 4), "\(name): Ready for all, and for each of three, in one piece; saw \(words)")
                    XCTAssertTrue(words.has("PEANUT") && words.has("ALLERGY"), "\(name): the whole allergy note; saw \(words)")
                    for word in ["roasted", "chicken", "sweet", "peppers", "potatoes"] { XCTAssertTrue(words.has(word), "\(name): \(word) of the dish in one piece; saw \(words)") }
                    XCTAssertFalse(words.isCutOff, "\(name): nothing ends in dots; saw \(words)")
                    if undo, size.isAccessibilitySize {
                        XCTAssertTrue(words.has(String(localized: "Undo")), "\(name): Undo in one piece; saw \(words)")
                    }
                }
                // Before the first tap: one Start for all, and one for each.
                let name = "ticket-\(size)-\(Int(width))-new"
                let words = try read(draw(station(order([1, 2, 10], state: "queued", undo: false), open: true), width: width, size: size, name: name))
                for number in [1, 2, 10] { XCTAssertTrue(words.has(String(localized: "Portion \(number)")), "\(name): portion \(number) can be read, saw \(words)") }
                XCTAssertTrue(words.has(String(localized: "Start"), times: 4), "\(name): Start for all, and for each of three, in one piece; saw \(words)")
                XCTAssertFalse(words.isCutOff, "\(name): nothing ends in dots; saw \(words)")
            }
        }
    }

    /// An allergy that came after the start: what the dish is made with, what it is asked for with now,
    /// and, once it was kept as made, that it was made before. In whole words at every size.
    func testAnAllergyThatCameAfterTheStartCanBeRead() throws {
        for size in sizes {
            for width in widths {
                for (what, open) in [("changed", true), ("kept", false)] {
                    let ticket = try order([1], state: "preparing", undo: false, asks: "SHELLFISH ALLERGY", open: open)
                    for (place, view) in [("station", AnyView(station(ticket, open: false))), ("pass", AnyView(try pass(ticket)))] {
                        let name = "\(what)-\(place)-\(size)-\(Int(width))"
                        let words = try read(draw(view, width: width, size: size, name: name))
                        for word in ["SHELLFISH", "ALLERGY"] { XCTAssertTrue(words.has(word), "\(name): \(word); saw \(words)") }
                        XCTAssertFalse(words.isCutOff, "\(name): nothing ends in dots; saw \(words)")
                    }
                }
            }
        }
    }

    /// The iPad mini has two narrow Pass columns. Its bordered buttons can truncate a
    /// single action even after the pair has switched from horizontal to vertical.
    func testChangeActionsFitANarrowPassColumn() throws {
        let ticket = try order([1], state: "preparing", undo: false, asks: "No salt", open: true)
        for size in [DynamicTypeSize.accessibility2, .accessibility5] {
            for width in [CGFloat(320), 349] {
                let name = "pass-actions-\(size)-\(Int(width))"
                let words = try read(draw(pass(ticket), width: width, size: size, name: name, style: .dark, contrast: .high))
                for decision in ["retain", "replace"] {
                    for word in DecisionSheet.title(decision).split(separator: " ") where word.count >= 3 {
                        XCTAssertTrue(words.has(String(word)), "\(name): missing \(word) in \(words)")
                    }
                }
                XCTAssertFalse(words.isCutOff, "\(name): truncated action in \(words)")
            }
        }
    }

    /// After the food left: the ticket names the dish and the allergy, and both answers are on it.
    func testAChangeAfterHandOffSaysWhatChanged() throws {
        for size in sizes {
            for width in widths {
                let ticket = try order([1, 2], state: "ready", undo: false, asks: "SHELLFISH ALLERGY", late: true)
                let name = "late-\(size)-\(Int(width))"
                let words = try read(draw(pass(ticket), width: width, size: size, name: name))
                // A button of two words may take two lines, and never breaks one of them.
                let buttons = ["dismiss", DecisionSheet.replacement].flatMap { DecisionSheet.title($0).split(separator: " ").map(String.init) }
                for word in ["SHELLFISH", "ALLERGY", "chicken", "Soda"] + buttons {
                    XCTAssertTrue(words.has(word), "\(name): \(word); saw \(words)")
                }
                XCTAssertFalse(words.isCutOff, "\(name): nothing ends in dots; saw \(words)")
            }
        }
    }

    /// A tap, and the end of the time to undo, change what a row says and never where anything is.
    func testNothingMovesWhenAStepIsTakenOrTheTimeToUndoIsOver() throws {
        for size in sizes {
            for width in widths {
                for portions in [[1], [1, 2]] {
                    let closed: [(String, Bool)] = [("queued", false), ("preparing", true), ("preparing", false), ("ready", true), ("ready", false)]
                    let heights = try closed.map { try height(station(order(portions, state: $0.0, undo: $0.1), open: false), width: width, size: size) }
                    XCTAssertEqual(try XCTUnwrap(heights.max()), try XCTUnwrap(heights.min()), accuracy: 1, "\(portions.count) at \(size), \(width) wide: \(heights)")
                    // An opened row gets "Report a mistake" once it is started; from there on nothing moves.
                    let opened = try closed.dropFirst().map { try height(station(order(portions, state: $0.0, undo: $0.1), open: true), width: width, size: size) }
                    XCTAssertEqual(try XCTUnwrap(opened.max()), try XCTUnwrap(opened.min()), accuracy: 1, "\(portions.count) opened at \(size), \(width) wide: \(opened)")
                }
            }
        }
    }

    /// A button is as high and as wide as its words, on one line or on more.
    func testTheWordsOfAButtonAreInsideIt() throws {
        let buttons: [(String, AnyView)] = [
            ("mistake", AnyView(QuietWordsButton(words: String(localized: "Report a mistake"), symbol: "exclamationmark.bubble") {})),
            ("mistake-one", AnyView(QuietWordsButton(words: String(localized: "Report a mistake with one"), symbol: "exclamationmark.bubble") {})),
            ("start", AnyView(ActionButton(title: String(localized: "Start"), symbol: "flame.fill", prominent: false) {})),
            ("menu", AnyView(ActionButton(title: String(localized: "Update the menu from the POS"), symbol: "arrow.down.circle", prominent: false) {})),
        ]
        for (what, button) in buttons {
            for size in sizes {
                for width in [CGFloat(260), 300, 330, 385] {
                    let name = "words-\(what)-\(size)-\(Int(width))"
                    let view = button.frame(maxWidth: .infinity, alignment: .leading).padding(20).background(Color.white)
                    let picture = try draw(view, width: width, size: size, name: name)
                    let ground = try XCTUnwrap(extent(of: picture) { min($0, $1, $2) < 241 }, "\(name): the button is drawn")
                    let ink = try XCTUnwrap(extent(of: picture) { max($0, $1, $2) - min($0, $1, $2) > 45 }, "\(name): its words are drawn")
                    // Two pixels for each point: at least three points around the words.
                    XCTAssertTrue(ground.insetBy(dx: 6, dy: 6).contains(ink), "\(name): the words \(ink) are inside the button \(ground)")
                }
            }
        }
    }

    /// A layout with little room does not make a button lower than its words.
    func testAButtonOfTwoLinesIsNotSqueezed() {
        for size in sizes {
            for width in widths {
                let button = QuietWordsButton(words: String(localized: "Report a mistake with one"), symbol: "exclamationmark.bubble") {}
                let controller = UIHostingController(rootView: button.environment(\.dynamicTypeSize, size))
                controller.safeAreaRegions = []
                let free = controller.sizeThatFits(in: CGSize(width: width - 60, height: 20000)).height
                let squeezed = controller.sizeThatFits(in: CGSize(width: width - 60, height: 20)).height
                XCTAssertEqual(squeezed, free, accuracy: 1, "at \(size), \(width) wide")
            }
        }
    }

    // MARK: Colours, as they are drawn

    /// White words on the red that destroys something, on the pixels of the real button.
    func testTheWordsOfAButtonAreReadableOnItsColour() throws {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for contrast in [UIAccessibilityContrast.normal, .high] {
                for (what, role) in [("destructive", ButtonRole.destructive), ("main", nil)] as [(String, ButtonRole?)] {
                    let name = "button-\(what)-\(style == .dark ? "dark" : "light")\(contrast == .high ? "-more-contrast" : "")"
                    let picture = try draw(ActionButton(title: String(localized: "Delete account"), role: role) {}, width: 350, size: .large, name: name, style: style, contrast: contrast)
                    let fill = try XCTUnwrap(commonColour(of: picture), "\(name) has a colour")
                    let ratio = 1.05 / (fill.luminance + 0.05)
                    XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(name): white on \(fill)")
                    if role != nil { XCTAssertGreaterThan(fill.red, fill.green + 0.3, "\(name) still reads as destructive: \(fill)") }
                }
            }
        }
    }

    /// The expediter needs to read the action while waiting for the last dish. Changing
    /// its availability must leave the same target under the finger.
    func testHandOffStaysLegibleAndTheSameSizeWhileWaiting() throws {
        func handoff(disabled: Bool) -> some View {
            ActionButton(title: String(localized: "Hand off"), symbol: "tray.and.arrow.up.fill", disabled: disabled) {}
                .background(Color(uiColor: .secondarySystemGroupedBackground))
        }
        for style in [UIUserInterfaceStyle.light, .dark] {
            for contrast in [UIAccessibilityContrast.normal, .high] {
                for size in [DynamicTypeSize.large, .accessibility5] {
                    let name = "handoff-\(style == .dark ? "dark" : "light")-\(contrast == .high ? "high" : "normal")-\(size)"
                    let waiting = try draw(handoff(disabled: true), width: 330, size: size, name: "\(name)-waiting", style: style, contrast: contrast)
                    let ready = try draw(handoff(disabled: false), width: 330, size: size, name: "\(name)-ready", style: style, contrast: contrast)
                    XCTAssertEqual(waiting.size, ready.size, name)
                    for (state, picture) in [("waiting", waiting), ("ready", ready)] {
                        // Sample inside the button, clear of its rounded ends and border.
                        let (bytes, width) = try XCTUnwrap(pixels(of: picture))
                        let height = bytes.count / (4 * width)
                        var counts: [Colour: Int] = [:]
                        for y in 12 ..< height - 12 {
                            for x in width / 4 ..< 3 * width / 4 {
                                let i = 4 * (y * width + x)
                                let colour = Colour(red: Double(bytes[i]) / 255, green: Double(bytes[i + 1]) / 255, blue: Double(bytes[i + 2]) / 255)
                                counts[colour, default: 0] += 1
                            }
                        }
                        let colours = counts.sorted { $0.value > $1.value }.map(\.key)
                        let fill = try XCTUnwrap(colours.first)
                        let ink = try XCTUnwrap(colours.dropFirst().first)
                        let ratio = (max(ink.luminance, fill.luminance) + 0.05) / (min(ink.luminance, fill.luminance) + 0.05)
                        XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(name) \(state): \(ink) on \(fill)")
                    }
                }
            }
        }
    }

    /// The quiet words of a form as the system lays them out: its title, a value and its note, each on the
    /// ground it is drawn on. Measured on the pixels, because the system would use a paler grey of its own.
    func testQuietWordsCanBeRead() throws {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for contrast in [UIAccessibilityContrast.normal, .high] {
                let forms: [(String, AnyView)] = [
                    ("title", AnyView(Form { FormSection("Changes after cooking started") { Color.clear } })),
                    ("note", AnyView(Form { FormSection { Color.clear } footer: { Text("The reason is kept with the order history.") } })),
                    ("value", AnyView(Form { FormSection { Text("The reason is kept with the order history.").foregroundStyle(Color.quiet) } })),
                ]
                for (what, form) in forms {
                    let name = "quiet-\(what)-\(style == .dark ? "dark" : "light")\(contrast == .high ? "-more-contrast" : "")"
                    let picture = try draw(form.frame(height: 260), width: 385, size: .accessibility1, name: name, style: style, contrast: contrast)
                    let ratio = try XCTUnwrap(contrastOfWords(in: picture), "\(name): words are drawn")
                    XCTAssertGreaterThanOrEqual(ratio, 4.5, name)
                    // Quiet all the same: it is not the ordinary text.
                    XCTAssertLessThan(ratio, 13, "\(name) is still quieter than what matters")
                }
            }
        }
    }

    /// What an empty screen says under its title, and what a row with a menu has chosen, are in the same quiet
    /// colour, not in the system's paler one.
    func testAnEmptyScreenAndAChoiceCanBeRead() throws {
        for contrast in [UIAccessibilityContrast.normal, .high] {
            let forms: [(String, AnyView)] = [
                ("empty", AnyView(Form { FormSection { NothingFound(words: "Pickles") } })),
                ("choice", AnyView(Form {
                    FormSection {
                        Picker("Kitchen state", selection: .constant("ready")) { Text("Ready to hand off").tag("ready") }.quietChoice()
                    }
                })),
            ]
            for (what, form) in forms {
                // The native menu also honors Increase Contrast on the device, even when the
                // test window requests normal contrast. SwiftUI's empty text uses the window.
                let systemContrast = what == "choice" && UIAccessibility.isDarkerSystemColorsEnabled
                let traits = UITraitCollection {
                    $0.userInterfaceStyle = .light
                    $0.accessibilityContrast = systemContrast ? .high : contrast
                }
                var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
                XCTAssertTrue(UIColor(Color.quiet).resolvedColor(with: traits).getRed(&red, green: &green, blue: &blue, alpha: &alpha))
                let wanted = [red, green, blue].map { Int(($0 * 255).rounded()) }
                let name = "quiet-\(what)-light\(contrast == .high ? "-more-contrast" : "")"
                let picture = try draw(form.frame(height: 420), width: 385, size: .accessibility1, name: name, contrast: contrast)
                let pixels = try XCTUnwrap(self.pixels(of: picture)?.bytes)
                var solid = 0
                for i in stride(from: 0, to: pixels.count, by: 4) where (0 ..< 3).allSatisfy({ abs(Int(pixels[i + $0]) - wanted[$0]) <= 2 }) { solid += 1 }
                XCTAssertGreaterThan(solid, 500, "\(name): the words are in the quiet colour")
            }
        }
    }

    /// A changed item on its orange ground, and a code to copy, in the appearances Codex asked about.
    func testAChangedItemAndACodeCanBeReadInEveryAppearance() throws {
        let board = try Fixture.decode(Board.self, "board-expediter")
        let changed = try XCTUnwrap(board.orders.first { !$0.changes.isEmpty }, "a ticket that needs a decision")
        let workspace = try workspace()
        for style in [UIUserInterfaceStyle.light, .dark] {
            for contrast in [UIAccessibilityContrast.normal, .high] {
                let name = "change-\(style == .dark ? "dark" : "light")\(contrast == .high ? "-more-contrast" : "")"
                let ticket = ExpediterTicket(order: changed, workspace: workspace, runner: ActionRunner(), open: .constant([]), handoff: {}, undoHandoff: {}, present: { _ in })
                let words = try read(draw(ticket, width: 385, size: .large, name: name, style: style, contrast: contrast))
                for decision in changed.changes[0].allowedDecisions { XCTAssertTrue(words.has(DecisionSheet.title(decision)), "\(name): \(decision); saw \(words)") }
            }
        }
        for size in sizes {
            let words = try read(draw(CodeCard(code: "WXYZ-2345-HJKM-6789"), width: 320, size: size, name: "code-\(size)"))
            for group in ["WXYZ", "2345", "HJKM", "6789"] { XCTAssertTrue(words.has(group), "code at \(size): \(group); saw \(words)") }
        }
    }

    // MARK: Tickets

    /// The same dish as often as there are numbers, all at the same step.
    ///
    /// `asks` is a note that came later; `open` says that it still needs a decision, `late` that the food had left.
    private func order(_ portions: [Int], state: String, undo: Bool, asks: String? = nil, open: Bool = false, late: Bool = false) throws -> BoardOrder {
        let dish = "Slow-roasted chicken with sweet peppers and potatoes"
        let sauce = [["name": "Extra sauce on the side", "quantity": "1"]]
        let format = ISO8601DateFormatter()
        let soon: Any = undo ? format.string(from: Date().addingTimeInterval(600)) : NSNull()
        let ago = format.string(from: Date().addingTimeInterval(-70))
        let list: [[String: Any]] = portions.map { number in
            [
                "attemptId": "attempt-\(number)", "orderLineId": "line", "portionNo": number, "attemptNumber": 1, "version": 1, "state": state, "quantity": "1",
                "itemName": dish, "variationName": NSNull(),
                "modifiers": sauce, "note": asks == nil ? "PEANUT ALLERGY" as Any : NSNull(),
                "orderNow": asks.map { ["itemName": dish, "modifiers": sauce, "note": $0] as [String: Any] } as Any? ?? NSNull(), "coverage": "complete",
                "isRemake": false, "remakeReason": NSNull(), "hasOpenChange": open, "startedAt": NSNull(), "readyAt": NSNull(),
                "tasks": [[
                    "id": "task-\(number)", "stationId": "grill", "stationLabel": "Grill", "state": state, "startedAt": NSNull(), "readyAt": NSNull(),
                    "startedBy": NSNull(), "mine": true, "undoStartUntil": state == "preparing" ? soon : NSNull(), "undoReadyUntil": state == "ready" ? soon : NSNull(),
                ] as [String: Any]],
            ]
        }
        var changes: [[String: Any]] = []
        if open || late {
            func line(_ id: String, _ name: String, _ change: String, _ note: Any) -> [String: Any] {
                ["orderLineId": id, "itemName": name, "change": change, "quantity": "2", "leftKitchen": "2", "modifiers": [], "note": note]
            }
            changes = [[
                "id": "change", "kind": late ? "late_change_after_handoff" : "modifier_changed", "summary": "Changed", "itemName": late ? NSNull() : dish as Any,
                "newModifiers": late ? NSNull() : sauce as Any, "newNote": late ? NSNull() : asks as Any? ?? NSNull(), "attemptId": late ? NSNull() : "attempt-1" as Any,
                "orderLineId": late ? NSNull() : "line" as Any, "sourceRevisionNo": 2, "createdAt": ago,
                "allowedDecisions": late ? ["dismiss", "open_replacement_run"] : ["retain", "replace"],
                "lines": late ? [line("line", dish, "changed", asks as Any? ?? NSNull()), line("soda", "Soda", "added", NSNull())] as Any : NSNull(),
            ]]
        }
        let json: [String: Any] = [
            "id": "order", "displayReference": "6351", "serviceType": "takeout", "tableRef": NSNull(), "pickupRef": "A7", "version": 1,
            "kitchenState": "active", "commercialState": "open", "placedAt": ago, "firstReleasedAt": ago, "revisionNo": 1,
            "run": ["id": "run", "generation": 1, "kind": "original", "state": late ? "handed_off" : "active", "version": 1, "reason": NSNull(), "undoHandoffUntil": NSNull()] as [String: Any],
            "readiness": changes.isEmpty ? "waiting" : "blocked", "blockedReasons": [], "changes": changes, "portions": list, "heldLines": [], "blockedLines": [], "handoffs": [],
        ]
        return try RelayJSON.decoder.decode(BoardOrder.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func pass(_ ticket: BoardOrder) throws -> some View {
        ExpediterTicket(order: ticket, workspace: try workspace(), runner: ActionRunner(), open: .constant([]), handoff: {}, undoHandoff: {}, present: { _ in })
    }

    /// The owner's, who may decide everything.
    private func workspace() throws -> Workspace {
        let owner = try Fixture.decode(SessionOverview.self, "session-owner")
        let business = try XCTUnwrap(owner.businesses.first)
        return Workspace(businessId: business.id, businessName: business.name, role: business.role, isDemo: business.isDemo, location: try XCTUnwrap(business.locations.first),
                         deviceMode: nil, deviceLabel: nil, userName: owner.user.displayName)
    }

    private func station(_ ticket: BoardOrder, open: Bool) -> some View {
        StationTicket(order: ticket, runner: ActionRunner(), canReport: true, open: .constant(open ? Set(KitchenWork.stationGroups(ticket).map(\.id)) : []),
                      act: { _, _ in }, report: { _ in })
    }

    // MARK: Drawing

    private func host(_ view: some View, width: CGFloat, size: DynamicTypeSize) -> UIHostingController<AnyView> {
        // As in a list that scrolls: as high as it needs to be, whatever room there is.
        let controller = UIHostingController(rootView: AnyView(view.frame(width: width).fixedSize(horizontal: false, vertical: true).environment(\.dynamicTypeSize, size)))
        controller.safeAreaRegions = []
        return controller
    }

    private func height(_ view: some View, width: CGFloat, size: DynamicTypeSize) throws -> CGFloat {
        host(view, width: width, size: size).sizeThatFits(in: CGSize(width: width, height: 20000)).height
    }

    /// The view on a real window at twice its size, as it is on a screen.
    private func draw(_ view: some View, width: CGFloat, size: DynamicTypeSize, name: String, style: UIUserInterfaceStyle = .light,
                      contrast: UIAccessibilityContrast = .normal) throws -> UIImage {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first, "the app has a window")
        let controller = host(view, width: width, size: size)
        let window = UIWindow(windowScene: scene)
        window.traitOverrides.userInterfaceStyle = style
        window.traitOverrides.accessibilityContrast = contrast
        let ground = UIViewController()
        window.rootViewController = ground
        window.isHidden = false
        defer { window.isHidden = true }
        ground.addChild(controller)
        ground.view.addSubview(controller.view)
        controller.didMove(toParent: ground)
        controller.view.backgroundColor = .systemGroupedBackground
        let frame = CGRect(x: 0, y: 0, width: width, height: ceil(controller.sizeThatFits(in: CGSize(width: width, height: 20000)).height))
        controller.view.frame = frame
        controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let picture = UIGraphicsImageRenderer(bounds: frame, format: format).image { controller.view.layer.render(in: $0.cgContext) }
        let kept = XCTAttachment(image: picture)
        kept.name = "layout-\(Bundle.main.preferredLocalizations.first ?? "en")-\(name)"
        kept.lifetime = .keepAlways
        add(kept)
        return picture
    }

    // MARK: Reading

    /// The lines of a picture, as somebody reads them.
    private struct Words: CustomStringConvertible {
        let lines: [String]
        var description: String { lines.joined(separator: " | ") }

        private static func plain(_ text: String) -> String { text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil) }

        /// The same picture in other pieces: read only when a word was not found, because the reader sometimes
        /// passes over a line that is plainly there.
        let again: () -> [String]

        func has(_ words: String, times: Int = 1) -> Bool { count(words, in: lines) >= times || count(words, in: again()) >= times }

        /// Words that did not fit end in dots.
        var isCutOff: Bool { lines.contains { $0.contains("…") || $0.contains("..") } }

        /// How often the words are there whole, so that "Portion 1" is not found in "Portion 10". The round end
        /// of a button is sometimes read as one more letter ("Listor", "Deshacerl"), so after a letter one
        /// is let through: a word that is broken or cut off has fewer letters, never one more.
        private func count(_ words: String, in lines: [String]) -> Int {
            // What stands before is not looked at: a tick beside a word is sometimes read as a letter of it.
            let pattern = NSRegularExpression.escapedPattern(for: Self.plain(words)) + (words.last?.isLetter == true ? "\\p{L}?" : "") + "(?![\\p{L}\\p{N}])"
            let text = Self.plain(lines.joined(separator: "\n"))
            return (try? NSRegularExpression(pattern: pattern))?.numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text)) ?? 0
        }
    }

    /// A long picture is read in pieces: shrunk to be read at once, its small words would be lost.
    private func read(_ picture: UIImage) throws -> Words {
        let whole = try XCTUnwrap(picture.cgImage)
        return Words(lines: try Self.lines(of: whole, piece: whole.width * 3 / 2)) { (try? Self.lines(of: whole, piece: whole.width)) ?? [] }
    }

    private nonisolated static func lines(of whole: CGImage, piece: Int) throws -> [String] {
        var lines: [(CGFloat, String)] = []
        var top = 0
        while top < whole.height {
            // Pieces lie over each other by a third. A line in both is taken from the one it is whole in.
            let height = min(piece, whole.height - top)
            let part = try XCTUnwrap(whole.cropping(to: CGRect(x: 0, y: top, width: whole.width, height: height)))
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = false
            request.recognitionLanguages = ["en-US", "es-ES"]
            try VNImageRequestHandler(cgImage: part).perform([request])
            for found in request.results ?? [] {
                guard let text = found.topCandidates(1).first?.string else { continue }
                let middle = CGFloat(top) + (1 - found.boundingBox.midY) * CGFloat(height)
                let own = CGFloat(top + (top == 0 ? 0 : piece / 6)) ..< CGFloat(top + height == whole.height ? whole.height : top + piece * 5 / 6)
                if own.contains(middle) { lines.append((middle, text)) }
            }
            if top + height == whole.height { break }
            top += piece * 2 / 3
        }
        return lines.sorted { $0.0 < $1.0 }.map(\.1)
    }

    private struct Colour: CustomStringConvertible, Hashable {
        let red: Double
        let green: Double
        let blue: Double
        var description: String { String(format: "#%02X%02X%02X", Int(red * 255), Int(green * 255), Int(blue * 255)) }
        var luminance: Double {
            func linear(_ value: Double) -> Double { value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
            return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
        }
    }

    private func pixels(of picture: UIImage) -> (bytes: [UInt8], width: Int)? {
        guard let image = picture.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
        pixels.withUnsafeMutableBytes { bytes in
            CGContext(data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?
                .draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        }
        return (pixels, image.width)
    }

    /// The smallest box around every pixel that is like this.
    private func extent(of picture: UIImage, where matches: (Int, Int, Int) -> Bool) -> CGRect? {
        guard let (bytes, width) = self.pixels(of: picture) else { return nil }
        var (left, top, right, bottom) = (Int.max, Int.max, -1, -1)
        for i in stride(from: 0, to: bytes.count, by: 4) where matches(Int(bytes[i]), Int(bytes[i + 1]), Int(bytes[i + 2])) {
            let (x, y) = (i / 4 % width, i / 4 / width)
            (left, top, right, bottom) = (min(left, x), min(top, y), max(right, x), max(bottom, y))
        }
        return right < 0 ? nil : CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)
    }

    /// How far the words stand out: the most any pixel does from the two grounds of a form, whichever is nearer.
    private func contrastOfWords(in picture: UIImage) -> Double? {
        guard let pixels = self.pixels(of: picture)?.bytes else { return nil }
        var counts: [Colour: Int] = [:]
        for i in stride(from: 0, to: pixels.count, by: 4) {
            counts[Colour(red: Double(pixels[i]) / 255, green: Double(pixels[i + 1]) / 255, blue: Double(pixels[i + 2]) / 255), default: 0] += 1
        }
        // The page and the card cover far more than any word does. The solid middle of the strokes is one colour.
        let grounds = counts.filter { $0.value > 20000 }.map(\.key.luminance)
        let ink = counts.filter { $0.value > 30 && $0.value <= 20000 }.map(\.key.luminance)
        func ratio(_ a: Double, _ b: Double) -> Double { (max(a, b) + 0.05) / (min(a, b) + 0.05) }
        return ink.compactMap { word in grounds.map { ratio(word, $0) }.min() }.max()
    }

    /// The colour most of the coloured pixels have: the fill of the button.
    private func commonColour(of picture: UIImage) -> Colour? {
        guard let pixels = self.pixels(of: picture)?.bytes else { return nil }
        var counts: [Colour: Int] = [:]
        for i in stride(from: 0, to: pixels.count, by: 4) {
            let (r, g, b) = (pixels[i], pixels[i + 1], pixels[i + 2])
            guard max(r, g, b) - min(r, g, b) > 45 else { continue }
            counts[Colour(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255), default: 0] += 1
        }
        return counts.max { $0.value < $1.value }?.key
    }
}

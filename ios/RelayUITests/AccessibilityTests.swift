import XCTest

/// Larger text, dark appearance and the system accessibility audit on the screens staff use most.
///
/// The app runs at an accessibility text size in dark mode. On each screen the test keeps a
/// screenshot and runs Xcode's accessibility audit (contrast, element descriptions, hit regions,
/// Dynamic Type support, clipped text, traits). Every finding is recorded in the
/// `accessibility-audit` attachment, and the test fails if any finding is left.
final class AccessibilityTests: RelayUITestCase {
    private var findings: [String] = []
    private var audited: [String] = []

    override func setUp() {
        super.setUp()
        // One failing screen must not hide the findings on the others.
        continueAfterFailure = true
    }

    func testLargerTextDarkAppearanceAndAudit() throws {
        let api = try OwnerAPI()
        let ticket = String(format: "8%03d", Int(Date().timeIntervalSince1970) % 1000)
        _ = try api.posSendTicket(ticket: ticket, table: "6", items: [
            ["catalogId": "itm_burger", "qty": "2", "hold": "NONE", "mods": [["id": "mod_cheese"]], "note": "No onions"],
        ])
        waitUntil("the ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: ticket)) != nil }

        XCUIDevice.shared.appearance = .dark
        addTeardownBlock { XCUIDevice.shared.appearance = .light }
        let largerText = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]

        // Management screens, signed in as the owner.
        launch(reset: true, extraArguments: largerText)
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 60)
        audit("sign-in")
        signIn()
        waitFor(element("tile-orders-today"), "the overview", timeout: 60)
        audit("overview")

        openTab("Orders")
        reveal("order-\(ticket)", "the order in the list")
        audit("orders")
        tap("order-\(ticket)")
        waitFor(app.navigationBars["#\(ticket)"], "the order detail", timeout: 30)
        audit("order-detail")
        goBack()

        openTab("Kitchen")
        reveal("ticket-\(ticket)", "the ticket on the pass board")
        audit("pass-board")

        openTab("Inventory")
        waitFor(element("ingredient-Ground beef"), "the inventory list", timeout: 40)
        audit("inventory")
        tap("ingredient-Ground beef")
        waitFor(element("stock-on-hand"), "the ingredient detail", timeout: 30)
        audit("ingredient-detail")
        goBack()

        openTab("More")
        waitFor(element("more-team"), "the More list", timeout: 30)
        audit("more")

        // The station screen, on a paired device unlocked by a cook.
        let stations = try api.stations()
        let code = try api.pairingCode(label: "Accessibility check \(ticket)", mode: "station", stationIds: [try XCTUnwrap(stations["Grill"])])
        app.terminate()
        launch(reset: true, extraArguments: largerText)
        waitFor(element("signin-submit"), "the sign-in screen", timeout: 60)
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        audit("device-locked")
        unlock(Fixtures.grill)
        reveal("start-\(ticket)-1", "Start on the station board", timeout: 90)
        audit("station-board")

        let report = (["Audited at an accessibility text size in dark appearance: \(audited.joined(separator: ", "))", ""]
            + (findings.isEmpty ? ["No findings."] : findings)).joined(separator: "\n")
        let attachment = XCTAttachment(string: report)
        attachment.name = "accessibility-audit"
        attachment.lifetime = .keepAlways
        add(attachment)
        print("Accessibility audit\n\(report)")
        XCTAssertTrue(findings.isEmpty, "Accessibility findings:\n\(findings.joined(separator: "\n"))")
    }

    private func audit(_ screen: String) {
        capture("a11y-\(screen)")
        audited.append(screen)
        do {
            try app.performAccessibilityAudit { issue in
                var subject = "screen"
                if let element = issue.element, element.exists {
                    let name = element.identifier.isEmpty ? element.label : element.identifier
                    subject = "\(Self.typeName(element.elementType)) “\(name)”"
                }
                self.findings.append("\(screen): \(issue.compactDescription) (\(subject))")
                // Recorded; keep auditing so one run lists every finding.
                return true
            }
        } catch {
            findings.append("\(screen): the audit could not run (\(error.localizedDescription))")
        }
    }

    private static func typeName(_ type: XCUIElement.ElementType) -> String {
        switch type {
        case .button: return "button"
        case .staticText: return "text"
        case .textField: return "text field"
        case .secureTextField: return "secure field"
        case .image: return "image"
        case .cell: return "row"
        case .switch: return "switch"
        case .navigationBar: return "navigation bar"
        case .tabBar: return "tab bar"
        case .other: return "container"
        default: return "element \(type.rawValue)"
        }
    }
}

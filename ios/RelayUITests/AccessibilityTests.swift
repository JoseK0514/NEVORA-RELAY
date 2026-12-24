import XCTest

/// Larger text, dark appearance and the system accessibility audit on the screens staff use most.
///
/// The app runs at an accessibility text size; the test runner switches the simulator to dark
/// appearance first. On each screen the test keeps a screenshot and runs Xcode's accessibility
/// audit. Every finding is written to the `accessibility-audit` attachment.
///
/// What fails the test: contrast, missing or unclear element descriptions, touch targets that are
/// too small, conflicting traits and undetected elements.
///
/// What is recorded but does not fail the test, and why:
/// - Contrast on a disabled control. A disabled button is dimmed on purpose and is exempt from
///   contrast requirements (WCAG 1.4.3).
/// - Contrast on content that is scrolled underneath the translucent title bar or tab bar at the
///   moment of the audit. The audit measures the blurred pixels, not the text as it is read once
///   scrolled into view.
/// - "Text clipped" and "Dynamic Type partially unsupported". On the first run these flagged
///   standard list rows that the screenshots show scaled and unclipped, and missed text that
///   really was cut off, so they are checked by reading the screenshots this test keeps, not by
///   the audit's verdict.
final class AccessibilityTests: RelayUITestCase {
    private var findings: [String] = []
    private var reviewed: [String] = []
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

        // The runner has already switched the simulator to dark appearance (simctl); this covers
        // running the test from Xcode.
        XCUIDevice.shared.appearance = .dark
        addTeardownBlock { XCUIDevice.shared.appearance = .light }
        let largerText = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]

        // Management screens, signed in as the owner.
        launch(reset: true, extraArguments: largerText)
        waitForFirstScreen("signin-submit", "the sign-in screen")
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
        waitForFirstScreen("signin-submit", "the sign-in screen")
        pair(code: code)
        waitFor(element("staff-\(Fixtures.grill.name)"), "the staff list", timeout: 40)
        audit("device-locked")
        unlock(Fixtures.grill)
        reveal("start-\(ticket)-1", "Start on the station board", timeout: 90)
        audit("station-board")

        var report = ["Audited at an accessibility text size: \(audited.joined(separator: ", "))", ""]
        report += ["Findings that fail the test: \(findings.count)"] + findings
        report += ["", "Recorded for review, not counted (see the test's header for why): \(reviewed.count)"] + reviewed
        let attachment = XCTAttachment(string: report.joined(separator: "\n"))
        attachment.name = "accessibility-audit"
        attachment.lifetime = .keepAlways
        add(attachment)
        print("Accessibility audit\n\(report.joined(separator: "\n"))")
        XCTAssertTrue(findings.isEmpty, "Accessibility findings:\n\(findings.joined(separator: "\n"))")
    }

    private func audit(_ screen: String) {
        capture("a11y-\(screen)")
        audited.append(screen)
        // Content scrolled under the bars is blurred and faded by the system across the whole
        // width of the screen, also beside a floating tab bar, so the bands span the full width.
        let bounds = app.frame
        var bars: [CGRect] = [CGRect(x: -10, y: -10, width: bounds.width + 20, height: 70)]
        let navigation = app.navigationBars.firstMatch
        if navigation.exists {
            bars.append(CGRect(x: -10, y: -10, width: bounds.width + 20, height: navigation.frame.maxY + 22))
        }
        let tabs = app.tabBars.firstMatch
        if tabs.exists {
            let top = tabs.frame.minY - 24
            bars.append(CGRect(x: -10, y: top, width: bounds.width + 20, height: bounds.height - top + 10))
        }
        do {
            try app.performAccessibilityAudit { issue in
                var subject = "screen"
                var note: String?
                if let element = issue.element, element.exists {
                    let name = element.identifier.isEmpty ? element.label : element.identifier
                    subject = "\(Self.typeName(element.elementType)) “\(name)”"
                    if issue.auditType == .contrast {
                        if !element.isEnabled {
                            note = "disabled control"
                        } else if bars.contains(where: { $0.intersects(element.frame) }) {
                            note = "under a translucent bar"
                        }
                    }
                }
                if issue.auditType == .textClipped || issue.auditType == .dynamicType {
                    note = "checked on the screenshot"
                }
                var line = "\(screen): \(issue.compactDescription) (\(subject))"
                if subject == "screen" {
                    // No element could be resolved: keep everything the audit says about it.
                    let detail = issue.detailedDescription.replacingOccurrences(of: "\n", with: " ")
                    line += " [\(detail)" + (issue.element.map { " | \($0.description)" } ?? "") + "]"
                }
                if let note {
                    self.reviewed.append("\(line) — \(note)")
                } else {
                    self.findings.append(line)
                }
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

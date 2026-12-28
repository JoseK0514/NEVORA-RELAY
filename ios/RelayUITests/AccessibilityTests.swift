import Vision
import XCTest

/// Larger text, dark appearance and the system accessibility audit on the screens staff use most.
///
/// The app runs at an accessibility text size; the test runner switches the simulator to dark
/// appearance first. On each screen the test keeps a screenshot and runs Xcode's accessibility
/// audit. Every finding is written to the `accessibility-audit` attachment.
///
/// What fails the test: missing or unclear element descriptions, touch targets that are too
/// small, conflicting traits, undetected elements, and an audit that cannot run.
///
/// What is recorded but does not fail the test, and why:
/// - Contrast. Over three runs in dark appearance the audit flagged ordinary white text on the
///   dark card ("Add cheese", "Burger · 2 of 2": about 17:1), flagged a different set of texts
///   on each run, and for most findings could not say which element it meant. Its contrast
///   reading is therefore not used as a verdict. Contrast is asserted instead by
///   `RelayTests/ContrastTests`, which computes the ratio of every colour pairing the app
///   defines in light and dark appearance, and it is read on the screenshots this test keeps.
///   The audit did find one real problem on its first dark run (white on a light teal button),
///   which is fixed and now covered by ContrastTests.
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
        let plain = try api.posSendTicket(ticket: ticket, table: "6", items: [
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
        // The system sheet can still be on top after sign-in. Dismiss it before
        // checking the destination, so the audit can't photograph its fading text.
        answerPasswordPrompt()
        waitFor(element("review-day"), "Today", timeout: 60)
        XCTAssertFalse(app.buttons["Not Now"].exists, "The system prompt must be gone before auditing Today")
        XCTAssertTrue(element("day-previous").isHittable, "Today must be interactive")
        audit("today")
        scroll(to: element("today-average"), "Average time")
        tap("today-average")
        reveal("time-\(ticket)", "the ticket in the list behind Average time")
        audit("today-times")
        goBack()

        scroll(to: element("today-completed"), "Orders on Today", direction: .down)
        tap("today-completed")
        reveal("order-\(ticket)", "the order in the list")
        audit("orders")
        tap("order-\(ticket)")
        waitFor(app.navigationBars["#\(ticket)"], "the order detail", timeout: 30)
        audit("order-detail")
        goBack()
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
        scroll(to: element("ingredient-details"), "Details on the ingredient")
        tap("ingredient-details")
        waitFor(element("action-threshold"), "the ingredient's records", timeout: 30)
        audit("ingredient-records")
        goBack()
        goBack()

        openTab("Setup")
        waitFor(element("more-team"), "the Setup list", timeout: 30)
        audit("setup")
        tap("more-team", opening: "member-\(Fixtures.owner.name)")
        audit("team-and-devices")
        // At this text size the team fills a phone's screen, and what comes after it is further down.
        scroll(to: element("invite-person"), "Invite someone")
        capture("team-invite")
        goBack()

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
        reveal("start-group-\(ticket)-1", "Start on the station board", timeout: 90)
        audit("station-board")
        showEachPortion(ticket)
        reveal("start-\(ticket)-1", "Start for one portion in the opened row", timeout: 30)
        audit("station-board-row-open")

        // This ticket leaves the board, so that the next device sees all of it without scrolling: the audit
        // also reads words that are half under a bar, and cannot say which they are.
        try api.posAction(plain, ["action": "cancel"])

        // One that was changed after it was started, so that somebody has to decide.
        let changed = "9" + ticket.dropFirst()
        let posOrder = try api.posSendTicket(ticket: changed, table: "7", items: [["catalogId": "itm_burger", "qty": "1", "hold": "NONE", "mods": []]])
        waitUntil("the second ticket reaches the kitchen", timeout: 40) { (try? api.order(reference: changed)) != nil }
        let line = try api.startFirstPortion(orderReference: changed, station: "Grill", staff: Fixtures.grill)
        try api.posAction(posOrder, ["action": "set_mods", "uid": line, "mods": [["id": "mod_gluten_free"]]])
        // It stays on the board, where the next device audits it on the pass and at the station.
        app.terminate()
        launch(reset: true, extraArguments: largerText)
        waitForFirstScreen("signin-submit", "the sign-in screen")
        signIn()
        waitFor(element("review-day"), "Today", timeout: 60)
        scroll(to: element("today-completed"), "Orders on Today")
        tap("today-completed")
        reveal("order-\(changed)", "the changed order in the list")
        tap("order-\(changed)")
        let decide = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'order-decision-'"))
        scroll(to: decide.firstMatch, "the decision on the order", maxSwipes: 12)
        for index in 0 ..< decide.count { expectTarget(decide.element(boundBy: index).identifier) }
        audit("order-decision")

        // The iPad mini can clip the final word without an audit finding. The accessibility
        // label remains complete either way, so read the actual pixels of the button.
        openTab("Kitchen")
        let remake = reveal("decision-replace-\(changed)", "Remake with change on the Pass ticket")
        scroll(to: remake, "the whole remake action")
        capture("pass-remake-action")
        expectTarget("decision-replace-\(changed)")
        let image = try XCTUnwrap(remake.screenshot().image.cgImage)
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["en-US"]
        try VNImageRequestHandler(cgImage: image).perform([request])
        let words = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
        for word in ["remake", "with", "change"] {
            XCTAssertTrue(words.contains(word), "Pass does not show the whole action. Read: \(words)")
        }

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
        // The audit sometimes gives up on a busy screen; one more try before calling it a finding.
        for attempt in 1...2 {
            let findingsBefore = findings.count
            let reviewedBefore = reviewed.count
            do {
                try app.performAccessibilityAudit { issue in
                    var subject = "screen"
                    if let element = issue.element, element.exists {
                        let name = element.identifier.isEmpty ? element.label : element.identifier
                        subject = "\(Self.typeName(element.elementType)) “\(name)”"
                        // A finding with no name is found again on the screenshot by where it is.
                        if name.isEmpty {
                            let f = element.frame
                            subject += " at x \(Int(f.minX)), y \(Int(f.minY)), \(Int(f.width)) by \(Int(f.height))"
                        }
                    } else if let element = issue.element {
                        subject = "an element the audit named but the test could not find again: \(element)"
                    }
                    // The detailed description says what the audit saw, which a bare verdict does not.
                    let line = "\(screen): \(issue.compactDescription) (\(subject)) — \(issue.detailedDescription)"
                    if issue.auditType == .contrast {
                        self.reviewed.append("\(line) — asserted by ContrastTests and read on the screenshot")
                    } else if issue.auditType == .textClipped || issue.auditType == .dynamicType {
                        self.reviewed.append("\(line) — checked on the screenshot")
                    } else {
                        self.findings.append(line)
                    }
                    // Recorded; keep auditing so one run lists every finding.
                    return true
                }
                return
            } catch {
                if attempt == 2 {
                    findings.append("\(screen): the audit could not run (\(error.localizedDescription))")
                } else {
                    // Start the screen's list again so nothing is counted twice.
                    findings.removeSubrange(findingsBefore...)
                    reviewed.removeSubrange(reviewedBefore...)
                    Thread.sleep(forTimeInterval: 3)
                }
            }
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

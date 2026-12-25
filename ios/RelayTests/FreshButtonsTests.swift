import Foundation
import XCTest
@testable import Relay

/// A double tap must not take back the step it made, or make the next one.
final class FreshButtonsTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    private func rows(_ steps: [String: String], rows: Int = 1) -> FreshButtons.Layout { FreshButtons.Layout(steps: steps, rows: rows) }

    /// Shows one layout, then the next, and says whether the button in `place` is held and for how long.
    private func check(_ before: FreshButtons.Layout, _ after: FreshButtons.Layout, _ place: String, _ what: String, line: UInt = #line) {
        var fresh = FreshButtons()
        XCTAssertFalse(fresh.holds([place], in: before), "what a ticket shows first took nobody's place", line: line)
        fresh.note(before, at: start)
        XCTAssertFalse(fresh.holds([place], in: before), line: line)
        XCTAssertTrue(fresh.holds([place], in: after), "\(what): held from the first moment it is drawn", line: line)
        let shown = start.addingTimeInterval(20)
        fresh.note(after, at: shown)
        XCTAssertEqual(fresh.nextEnd, shown.addingTimeInterval(FreshButtons.seconds), line: line)
        fresh.release(at: shown.addingTimeInterval(FreshButtons.seconds - 0.01))
        XCTAssertTrue(fresh.holds([place], in: after), "\(what): still held", line: line)
        fresh.release(at: shown.addingTimeInterval(FreshButtons.seconds))
        XCTAssertFalse(fresh.holds([place], in: after), "\(what): free again", line: line)
        XCTAssertNil(fresh.nextEnd, line: line)
    }

    func testHandOffAndUndoEachWaitWhenTheyTakeTheOthersPlace() {
        let handoff = KitchenWork.passLayout(handoff: true, undo: false, replace: false)
        let undo = KitchenWork.passLayout(handoff: false, undo: true, replace: true)
        let replace = KitchenWork.passLayout(handoff: false, undo: false, replace: true)
        check(handoff, undo, KitchenWork.passPlace, "Hand off, then Undo")
        check(undo, handoff, KitchenWork.passPlace, "Undo, then Hand off")
        check(undo, replace, KitchenWork.passPlace, "Undo, then Open replacement when the time is over")
    }

    func testEachStepAtAStationWaitsAfterTheOneBeforeIt() {
        for (before, after) in [("queued", "preparing"), ("preparing", "queued"), ("preparing", "ready"), ("ready", "preparing")] {
            check(rows(["a": before]), rows(["a": after]), "a", "\(before), then \(after)")
        }
    }

    func testOnlyWhatChangedWaits() {
        var fresh = FreshButtons()
        fresh.note(rows(["a": "queued", "b": "queued"], rows: 2), at: start)
        let now = rows(["a": "preparing", "b": "queued"], rows: 2)
        fresh.note(now, at: start)
        XCTAssertTrue(fresh.holds(["a"], in: now))
        XCTAssertFalse(fresh.holds(["b"], in: now), "the next row can be started at once")
        // The same ticket read again does not make anyone wait longer.
        fresh.note(now, at: start.addingTimeInterval(0.5))
        XCTAssertEqual(fresh.nextEnd, start.addingTimeInterval(FreshButtons.seconds))
    }

    func testARowThatJoinsOrSplitsMovesTheOnesUnderIt() {
        var fresh = FreshButtons()
        fresh.note(rows(["a": "ready", "b": "preparing", "c": "queued"], rows: 3), at: start)
        let joined = rows(["a": "preparing", "b": "preparing", "c": "queued"], rows: 2)
        XCTAssertTrue(fresh.holds(["a", "b"], in: joined), "Undo Ready, then Ready on the joined row")
        XCTAssertTrue(fresh.holds(["c"], in: joined))
    }
}

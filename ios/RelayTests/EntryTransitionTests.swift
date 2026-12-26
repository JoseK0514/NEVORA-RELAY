import SwiftUI
import XCTest
@testable import Relay

/// Today fades in after signing in. Leaving it never does: what was on screen is gone at once.
final class EntryTransitionTests: XCTestCase {
    @MainActor func testOnlyEnteringFades() {
        XCTAssertEqual(RootView.entryAnimation(for: .ready, reduceMotion: false), .easeOut(duration: 0.28))
        XCTAssertNil(RootView.entryAnimation(for: .ready, reduceMotion: true))
        for phase in [AppModel.Phase.signedOut, .deviceLocked, .launching, .unreachable, .notConfigured] {
            XCTAssertNil(RootView.entryAnimation(for: phase, reduceMotion: false), "\(phase)")
        }
    }
}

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
        // Nothing private is on the connecting screen, so what follows it fades in.
        for phase in [AppModel.Phase.signedOut, .deviceLocked] {
            XCTAssertNotNil(RootView.entryAnimation(for: phase, after: .launching, reduceMotion: false), "\(phase)")
            XCTAssertNil(RootView.entryAnimation(for: phase, after: .launching, reduceMotion: true), "\(phase)")
        }
    }
}

extension EntryTransitionTests {
    /// A loading animation must not reach the incoming list's own layout transaction.
    @MainActor func testFirstResponseDoesNotAnimateListLayout() async {
        let loader = Loader<String>()
        let appeared = expectation(description: "The real list replaces the loading rows")
        var firstLayout = true
        let screen = LoadedContent(loader: loader, retry: {}) { value in
            List { Text(value) }
                .transaction { transaction in
                    guard firstLayout else { return }
                    firstLayout = false
                    XCTAssertNil(transaction.animation, "Loading must not animate the list's safe area or row positions")
                    appeared.fulfill()
                }
        }
        let host = UIHostingController(rootView: screen)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        await loader.load { "First row" }
        await fulfillment(of: [appeared], timeout: 4)
    }
}

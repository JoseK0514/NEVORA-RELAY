import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// When a kitchen screen may move something. A change that comes from another device waits until no
/// finger is on the glass and nothing was touched or scrolled for a moment, so that nothing slides
/// under a finger that is on its way down.
@MainActor
final class Hands {
    static let shared = Hands()

    /// A finger that never came up again (a lost event) stops counting after this.
    private static let forget: TimeInterval = 10
    private var downSince: Date?
    private var last = Date.distantPast
    /// The page is still gliding after a flick.
    var scrolling = false { didSet { last = Date() } }

    func press() {
        last = Date()
        downSince = last
    }

    func release() {
        last = Date()
        downSince = nil
    }

    func stir() { last = Date() }

    var pressed: Bool {
        guard let downSince else { return false }
        return Date().timeIntervalSince(downSince) < Self.forget
    }

    /// Returns at the first calm moment: no finger down, no scrolling, and still for `quiet` seconds.
    /// `atLeast` is for something that has to be seen leaving first; after `atMost` it goes ahead
    /// anyway, unless a finger is down. Throws when the wait is cancelled.
    func calm(quiet: TimeInterval, atLeast: TimeInterval = 0, atMost: TimeInterval = .infinity) async throws {
        let began = Date()
        while true {
            let waited = Date().timeIntervalSince(began)
            let busy = scrolling || Date().timeIntervalSince(last) < quiet
            if !pressed, waited >= atLeast, !busy || waited >= atMost { return }
            try await Task.sleep(for: .milliseconds(60))
        }
    }

    /// Returns once no finger is on the screen, so what is being pressed stays what it is. A resting
    /// hand holds things up for a second at most.
    func lifted() async {
        let began = Date()
        while pressed, !Task.isCancelled, Date().timeIntervalSince(began) < 1 {
            try? await Task.sleep(for: .milliseconds(40))
        }
    }
}

/// Tells `Hands` about every touch in the window without taking part in any: it never recognises
/// anything, so buttons, scrolling and VoiceOver work as if it were not there.
struct TouchWatcher: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { WatcherView() }
    func updateUIView(_ view: UIView, context: Context) {}

    private final class WatcherView: UIView {
        private let watcher = Watcher()

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("Not used from a storyboard") }

        override func willMove(toWindow newWindow: UIWindow?) {
            super.willMove(toWindow: newWindow)
            watcher.view?.removeGestureRecognizer(watcher)
            newWindow?.addGestureRecognizer(watcher)
            if newWindow == nil {
                Hands.shared.release()
                Hands.shared.scrolling = false
            }
        }
    }

    private final class Watcher: UIGestureRecognizer, UIGestureRecognizerDelegate {
        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
            delegate = self
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { Hands.shared.press() }
        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { Hands.shared.stir() }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches, event) }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches, event) }

        private func finish(_ touches: Set<UITouch>, _ event: UIEvent) {
            let others = (event.allTouches ?? []).subtracting(touches).contains { $0.phase != .ended && $0.phase != .cancelled }
            guard !others else { return }
            Hands.shared.release()
            state = .failed
        }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

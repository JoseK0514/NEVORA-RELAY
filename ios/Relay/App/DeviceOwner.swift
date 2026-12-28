import Combine
import LocalAuthentication
import SwiftUI
import UIKit

/// The system's own check: a face or finger where one is set up, and otherwise the device's passcode.
/// The passcode is always the way out, so a face that changed or was removed locks nobody out; whoever
/// knows the passcode could add a face anyway.
struct SystemOwnerCheck: OwnerCheck {
    var kind: OwnerCheckKind {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return .none }
        // Not set up, switched off for Relay, or locked after too many tries: the system asks for the passcode.
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return .passcode }
        switch context.biometryType {
        case .faceID: return .faceID
        case .touchID: return .touchID
        case .opticID: return .opticID
        default: return .passcode
        }
    }

    func confirm(_ reason: String) async -> OwnerCheckResult {
        // A new one each time: a context that said yes once goes on saying it.
        let context = LAContext()
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) ? .confirmed : .notConfirmed
        } catch let error as LAError where error.code == .passcodeNotSet {
            return .unavailable
        } catch {
            return .notConfirmed
        }
    }
}

/// Kept where the sign-in is kept, so that neither outlives the other.
final class KeychainLockMemory: LockMemory {
    private static let key = "app-lock-account"

    var account: String? {
        get { Keychain.get(Self.key) }
        set { if newValue != account { Keychain.set(newValue, for: Self.key) } }
    }
}

extension AppLock {
    static func onThisDevice() -> AppLock {
        let began = ContinuousClock.now
        let clock = { () -> TimeInterval in
            let passed = (ContinuousClock.now - began).components
            return TimeInterval(passed.seconds) + TimeInterval(passed.attoseconds) / 1e18
        }
        #if DEBUG
        // A simulator has no face to show. The UI tests answer for its owner: see AppLockTests.
        if let answer = ProcessInfo.processInfo.environment["RELAY_UI_OWNER_CHECK"] {
            let limit = ProcessInfo.processInfo.environment["RELAY_UI_LOCK_AFTER"].flatMap(TimeInterval.init) ?? AppLock.away
            return AppLock(check: PretendOwnerCheck(answer: answer), memory: KeychainLockMemory(), limit: limit, clock: clock)
        }
        #endif
        return AppLock(check: SystemOwnerCheck(), memory: KeychainLockMemory(), clock: clock)
    }
}

#if DEBUG
/// Says yes the first time it is asked by itself only when told to: "yes", or "no-then-yes".
private final class PretendOwnerCheck: OwnerCheck {
    private var answers: [OwnerCheckResult]
    let kind = OwnerCheckKind.faceID

    init(answer: String) { answers = answer == "no-then-yes" ? [.notConfirmed, .confirmed] : [.confirmed] }

    func confirm(_ reason: String) async -> OwnerCheckResult {
        try? await Task.sleep(for: .milliseconds(300))
        return answers.count > 1 ? answers.removeFirst() : answers[0]
    }
}
#endif

/// Covers Relay while it is not in front, and keeps it covered until its owner has been asked for.
///
/// It is a window of its own above everything else. A cover inside the app's own screen would leave an
/// open sheet or alert uncovered, and would throw away what was being typed.
@MainActor
final class PrivacyShield {
    private let model: AppModel
    private var window: UIWindow?
    private var watching: Set<AnyCancellable> = []

    init(model: AppModel) {
        self.model = model
        let lock = model.appLock
        // Opened from nothing: covered before the first picture, and not only once it is in front.
        on(UIScene.willEnterForegroundNotification) {}
        on(UIApplication.willResignActiveNotification) { lock.leftFront() }
        on(UIApplication.didEnterBackgroundNotification) { lock.wentToBackground() }
        on(UIApplication.didBecomeActiveNotification) { lock.cameToFront() }
        // Turned on, unlocked or signed out: nothing about the app coming or going.
        lock.objectWillChange.receive(on: DispatchQueue.main).sink { [weak self] in self?.update() }.store(in: &watching)
    }

    /// The cover is up before the system takes its picture for the app switcher.
    private func on(_ name: Notification.Name, _ change: @escaping @MainActor () -> Void) {
        NotificationCenter.default.publisher(for: name).sink { [weak self] _ in
            MainActor.assumeIsolated {
                change()
                self?.update()
            }
        }
        .store(in: &watching)
    }

    private func update() {
        guard let cover = model.appLock.cover else { return remove() }
        if window == nil { put() }
        // Whatever is underneath is not there for VoiceOver either, and nothing goes on being typed into it.
        others.forEach { $0.accessibilityElementsHidden = true }
        if cover == .locked || UIApplication.shared.applicationState == .background {
            others.forEach { $0.endEditing(true) }
        }
        if cover == .locked, window?.isKeyWindow == false { window?.makeKey() }
    }

    private var scene: UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    private var others: [UIWindow] { (scene?.windows ?? []).filter { $0 !== window } }

    private func put() {
        guard let scene else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.backgroundColor = .systemBackground
        let content = UIHostingController(rootView: ShieldView().environmentObject(model).environmentObject(model.appLock))
        content.view.backgroundColor = .systemBackground
        cover.rootViewController = content
        cover.accessibilityViewIsModal = true
        cover.isHidden = false
        window = cover
        content.view.layoutIfNeeded()
    }

    private func remove() {
        guard let cover = window else { return }
        others.forEach { $0.accessibilityElementsHidden = false }
        window = nil
        cover.isUserInteractionEnabled = false
        cover.accessibilityElementsHidden = true
        // It comes at once and goes softly.
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2) { cover.alpha = 0 } completion: { _ in cover.isHidden = true }
        if cover.isKeyWindow { others.first { !$0.isHidden && $0.windowLevel == .normal }?.makeKey() }
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }
}

private struct ShieldView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var lock: AppLock
    @State private var leaving = false

    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            // The same layout in both, so the logo stays where it is when the buttons come.
            let isLocked = lock.cover == .locked
            locked(buttons: isLocked)
        }
        // Asks by itself once Relay is in front, and again only from the button.
        .task(id: lock.isAway) { await lock.unlockIfDue(reason: String(localized: "Open Relay")) }
    }

    private func locked(buttons: Bool) -> some View {
        // In the middle where it fits; otherwise it scrolls.
        ViewThatFits(in: .vertical) {
            content(buttons).frame(maxHeight: .infinity)
            ScrollView { content(buttons) }
        }
    }

    private func content(_ buttons: Bool) -> some View {
        VStack(spacing: 20) {
            RelayMark(size: 72).accessibilityHidden(true)
            VStack(spacing: 20) {
            Text("Relay is locked")
                .font(.title2.weight(.semibold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            if lock.cannotAsk {
                Text("This device has no passcode any more, so Relay can’t check that it’s you. Sign out, then sign in again.")
                    .foregroundStyle(Color.quiet)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("lock-unavailable")
            } else {
                ActionButton(title: lock.kind == .passcode || lock.kind == .none ? String(localized: "Unlock with passcode") : String(localized: "Unlock with \(lock.kind.name)"),
                             symbol: lock.kind.symbol, disabled: lock.isAsking) {
                    Task { await lock.unlock(reason: String(localized: "Open Relay")) }
                }
                .accessibilityIdentifier("lock-unlock")
            }
            Button {
                guard !leaving else { return }
                leaving = true
                Task { await model.signOut() }
            } label: {
                // On the words themselves: around the button it would add room that takes no tap.
                Text("Sign out instead").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("lock-sign-out")
            }
            .opacity(buttons ? 1 : 0)
            .disabled(!buttons)
            .accessibilityHidden(!buttons)
        }
        .padding(24)
        .frame(maxWidth: 420)
        .frame(maxWidth: .infinity)
    }
}

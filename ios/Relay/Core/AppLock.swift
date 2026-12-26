#if canImport(Combine)
import Combine
#endif
import Foundation

/// What this device can ask its owner for.
enum OwnerCheckKind: Equatable {
    case faceID, touchID, opticID, passcode
    /// No passcode is set, so there is nothing to ask for.
    case none

    /// As Apple writes it. The passcode is what is left when a face or finger cannot be used.
    var name: String {
        switch self {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        case .passcode, .none: return String(localized: "passcode")
        }
    }

    var symbol: String {
        switch self {
        case .faceID: return "faceid"
        case .touchID: return "touchid"
        case .opticID: return "opticid"
        case .passcode, .none: return "lock"
        }
    }
}

enum OwnerCheckResult: Equatable {
    case confirmed
    /// Not confirmed: closed, interrupted, or too many wrong tries. It can be asked again.
    case notConfirmed
    /// The device can no longer ask: its passcode was removed.
    case unavailable
}

/// Asks the device who is holding it. The app uses the system's own check; tests answer for it.
@MainActor
protocol OwnerCheck {
    var kind: OwnerCheckKind { get }
    func confirm(_ reason: String) async -> OwnerCheckResult
}

/// Where the choice is kept: the account it was made for, on this device only.
@MainActor
protocol LockMemory: AnyObject {
    var account: String? { get set }
}

/// Asks for Face ID (or Touch ID, or the passcode) before Relay shows anything, on a personal device
/// whose owner chose that. It is a cover on this device and not a way of signing in: the server knows
/// nothing about it, and a paired kitchen device never has it.
@MainActor
final class AppLock: ObservableObject {
    /// How long Relay may be away before it asks again.
    nonisolated static let away: TimeInterval = 60

    enum Cover: Equatable {
        /// Relay is not in front. What is on screen is hidden from the app switcher.
        case away
        /// It takes its owner's face, finger or passcode to go on.
        case locked
    }

    @Published private(set) var isOn = false
    @Published private(set) var isLocked = false
    @Published private(set) var isAway = false
    /// A check is on screen. Its own window takes the front, which is not somebody leaving.
    @Published private(set) var isAsking = false
    /// The device has no passcode any more: the only way on is to sign in again.
    @Published private(set) var cannotAsk = false

    private let check: OwnerCheck
    private let memory: LockMemory
    /// Seconds on a clock that goes on while the device sleeps, and that nobody can set back.
    private let clock: () -> TimeInterval
    private let limit: TimeInterval
    private var leftAt: TimeInterval?
    /// Relay asks by itself once each time it is opened. After "Cancel" it waits for the button.
    private var isDue = false
    /// One check at a time: an answer to one that was given up says nothing.
    private var asking = 0

    init(check: OwnerCheck, memory: LockMemory, limit: TimeInterval = AppLock.away, clock: @escaping () -> TimeInterval) {
        self.check = check
        self.memory = memory
        self.limit = limit
        self.clock = clock
    }

    var kind: OwnerCheckKind { check.kind }

    var cover: Cover? {
        guard isOn else { return nil }
        if isLocked { return .locked }
        return isAway ? .away : nil
    }

    // MARK: Who it is for

    /// Relay was opened. A session is still here from before, or it is not.
    func started(signedIn: Bool, paired: Bool) {
        if paired { return forget() }
        guard signedIn, memory.account != nil else { return }
        isOn = true
        isLocked = true
        isDue = true
    }

    /// The server said whose session this is. The choice counts again for the person who made it, and
    /// is gone when somebody else signs in.
    func belongs(to account: String, paired: Bool) {
        if paired { return forget() }
        guard let chosenBy = memory.account else { return }
        if chosenBy == account { isOn = true } else { forget() }
    }

    /// Signed out, deleted, or paired with a restaurant: nothing of the choice stays.
    func forget() {
        memory.account = nil
        sessionEnded()
    }

    /// The session ran out or was ended elsewhere. There is nothing left to cover, and the same person
    /// finds the choice as it was when they sign in again.
    func sessionEnded() {
        isOn = false
        isLocked = false
        cannotAsk = false
        leftAt = nil
        isDue = false
        isAsking = false
        asking += 1
    }

    // MARK: Turning it on and off

    /// On only after a check that went well, so nobody locks themselves out with one that does not work.
    func turnOn(for account: String, reason: String) async -> OwnerCheckResult {
        guard !isOn, !isAsking else { return .notConfirmed }
        let result = await ask(reason)
        guard result == .confirmed else { return result ?? .notConfirmed }
        memory.account = account
        isOn = true
        return .confirmed
    }

    func turnOff() { if !isLocked { forget() } }

    // MARK: Coming and going

    /// Something else is in front: the app switcher, a call, Control Center.
    func leftFront() { if !isAsking { isAway = true } }

    func wentToBackground() {
        isAway = true
        if isOn, leftAt == nil { leftAt = clock() }
        if isLocked { isDue = true }
    }

    func cameToFront() {
        if isOn, let leftAt, clock() - leftAt >= limit, !isLocked {
            isLocked = true
            isDue = true
        }
        leftAt = nil
        isAway = false
    }

    // MARK: Going on

    /// The check that comes up by itself when Relay is opened.
    func unlockIfDue(reason: String) async {
        guard isDue, isLocked, !isAway else { return }
        await unlock(reason: reason)
    }

    func unlock(reason: String) async {
        guard isLocked, !isAsking else { return }
        isDue = false
        switch await ask(reason) {
        case .confirmed: isLocked = false
        case .unavailable: cannotAsk = true
        case .notConfirmed, nil: break
        }
    }

    /// Nil when it was given up meanwhile, by signing out for example.
    private func ask(_ reason: String) async -> OwnerCheckResult? {
        asking += 1
        let mine = asking
        isAsking = true
        cannotAsk = false
        let result = await check.confirm(reason)
        guard mine == asking else { return nil }
        isAsking = false
        return result
    }
}

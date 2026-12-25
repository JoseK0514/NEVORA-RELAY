import Foundation

/// A PIN while it is being typed on the screen's own keys. The same rules as web/src/ui/Access.tsx.
///
/// A PIN has 4 to 8 digits and the server does not say how many a person's has: sending a guess at
/// four digits would count as a wrong try for everyone with a longer one. So a PIN is complete when
/// the person says so, with Unlock, which can be pressed from four digits on.
struct PinDraft: Equatable {
    static let shortest = 4
    static let longest = 8

    private(set) var digits = ""

    var count: Int { digits.count }
    var isEmpty: Bool { digits.isEmpty }
    /// Long enough to send.
    var canSend: Bool { count >= Self.shortest }
    /// How many places to show: at least four, and one for every digit typed.
    var places: Int { max(Self.shortest, count) }

    /// Answers whether the digit was taken: not a ninth one, and nothing but the digits 0 to 9.
    @discardableResult
    mutating func add(_ digit: Character) -> Bool {
        guard count < Self.longest, digit.isASCII, digit.isNumber else { return false }
        digits.append(digit)
        return true
    }

    mutating func deleteLast() { digits = String(digits.dropLast()) }
    mutating func clear() { digits = "" }
}

/// Why a PIN was not accepted, for as long as it is true.
enum PinRefusal: Equatable {
    case said(String)
    /// Too many wrong tries: nothing can be sent for this person before then.
    case wait(until: Date)

    init(_ error: Error, now: Date) {
        if let error = error as? APIError, error.code == "RATE_LIMITED", let seconds = error.retryAfterSeconds {
            self = .wait(until: now.addingTimeInterval(TimeInterval(seconds)))
        } else {
            self = .said(error.userMessage)
        }
    }

    /// The seconds that are left to wait, rounded up, so it never says 0 while there is still a wait.
    func secondsLeft(now: Date) -> Int {
        guard case let .wait(until) = self else { return 0 }
        return max(0, Int(until.timeIntervalSince(now).rounded(.up)))
    }

    func words(now: Date) -> String {
        switch self {
        case let .said(text): return text
        case .wait:
            let left = secondsLeft(now: now)
            return left > 0 ? APIError.tooManyTries(seconds: left) : String(localized: "You can try again now.")
        }
    }
}

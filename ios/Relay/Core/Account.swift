import Foundation

// The person's own account: what the server says about it, and what the screens work out from that.
// The rules are the server's: see docs/architecture/accounts.md.

// MARK: - Codes sent by email

/// A code was asked for. The answer is the same whether or not a message went out.
struct EmailChallenge: Decodable, Equatable {
    let challengeId: String
    let expiresInSeconds: Int
    let resendAfterSeconds: Int
}

/// What a code is for: the line above the field says no more than the app can know.
enum EmailCodeUse: Equatable {
    case signIn, newPassword, signUp, confirmAddress, changeAddress, proof

    /// A right code leads out of the sign-in screens.
    var signsIn: Bool { self == .signIn || self == .newPassword || self == .signUp }

    /// For signing in and a forgotten password nobody is told whether the address has an account.
    func sent(to email: String) -> String {
        switch self {
        case .signIn, .newPassword:
            return String(localized: "If \(email) is the confirmed email of a Relay account, a 6-digit code is on its way.")
        case .signUp:
            return String(localized: "We sent a message to \(email). Enter the 6-digit code in it.")
        case .confirmAddress, .changeAddress, .proof:
            return String(localized: "We sent a 6-digit code to \(email).")
        }
    }
}

/// Six digits, however they were typed or pasted: "123 456" and "123-456" are the same code.
enum EmailCode {
    static let length = 6

    static func digits(in text: String) -> String {
        String(text.compactMap(\.wholeNumberValue).filter { (0 ... 9).contains($0) }.map(String.init).joined().prefix(length))
    }

    static func isComplete(_ text: String) -> Bool { digits(in: text).count == length }
}

/// The codes this screen asked for, the newest first. Asking again does not end the one before, and
/// that message often arrives last: its code must not be called wrong.
struct EmailChallenges: Equatable {
    static let kept = 3
    private(set) var all: [EmailChallenge]

    init(_ first: EmailChallenge) { all = [first] }

    mutating func add(_ next: EmailChallenge) { all = Array(([next] + all).prefix(Self.kept)) }

    /// Tries the code on the newest and then on the earlier ones. When none takes it, the answer is what
    /// the newest one said.
    @MainActor
    func use(_ attempt: (String) async throws -> Void) async throws {
        var refusal: APIError?
        for challenge in all {
            do {
                return try await attempt(challenge.challengeId)
            } catch let error as APIError where error.code == "INVALID_CODE" || error.code == "CODE_EXPIRED" {
                if refusal == nil { refusal = error }
            }
        }
        if let refusal { throw refusal }
    }
}

/// How long until something can be asked for again.
struct Wait: Equatable {
    let until: Date

    init(seconds: Int, from now: Date) { until = now.addingTimeInterval(TimeInterval(max(0, seconds))) }

    /// Rounded up, so it never says 0 while there is still a wait.
    func secondsLeft(now: Date) -> Int { max(0, Int(until.timeIntervalSince(now).rounded(.up))) }
}

/// How a signed-in person shows that it is still them.
enum Proof: Equatable {
    case password(String)
    case code(challengeId: String, code: String)

    var json: JSONValue {
        switch self {
        case let .password(password): return ["password": .string(password)]
        case let .code(challengeId, code): return ["challengeId": .string(challengeId), "code": .string(code)]
        }
    }
}

// MARK: - What was typed

enum Typed {
    /// An address as it is sent. A pasted one often brings spaces or a line break along.
    static func email(_ text: String) -> String { text.filter { !$0.isWhitespace && !$0.isNewline } }

    /// Enough to be worth sending; the server decides.
    static func isEmail(_ text: String) -> Bool {
        let parts = email(text).split(separator: "@", omittingEmptySubsequences: false)
        return parts.count == 2 && !parts[0].isEmpty && parts[1].contains(".") && !parts[1].hasPrefix(".") && !parts[1].hasSuffix(".")
    }

    /// What is missing in an address that is not one yet.
    static func emailProblem(_ text: String) -> String {
        email(text).isEmpty ? String(localized: "Enter your email.") : String(localized: "Check the email address.")
    }

    /// What is wrong with a PIN being typed or pasted, in words. Nil while there is nothing to say: when
    /// it is empty, or simply not finished yet.
    static func pinProblem(_ text: String) -> String? {
        if !text.allSatisfy({ $0.isASCII && $0.isNumber }) { return String(localized: "A PIN has only digits, no spaces or letters.") }
        if text.count > PinDraft.longest { return String(localized: "A PIN has at most 8 digits.") }
        return nil
    }

    static func isPin(_ text: String) -> Bool {
        text.count >= PinDraft.shortest && text.count <= PinDraft.longest && text.allSatisfy { $0.isASCII && $0.isNumber }
    }
}

// MARK: - Where someone is signed in

struct SignInList: Decodable {
    struct SignIn: Decodable, Identifiable, Equatable {
        let id: String
        let deviceLabel: String?
        let current: Bool
        let signedInAt: Date
        let lastActiveAt: Date
        let expiresAt: Date
        let trusted: Bool

        var name: String { deviceLabel ?? String(localized: "Unknown device") }
    }

    let sessions: [SignIn]

    /// This device first, then the rest as the server sent them: the latest activity first.
    var ordered: [SignIn] { sessions.filter(\.current) + sessions.filter { !$0.current } }
    var others: Int { sessions.filter { !$0.current }.count }
}

struct SignInsEnded: Decodable {
    let ended: Int
}

struct EmailConfirmed: Decodable {
    let email: String
    let emailConfirmed: Bool
}

// MARK: - Deleting the account

struct DeletionPreview: Decodable, Equatable {
    struct Restaurant: Decodable, Identifiable, Equatable {
        struct Person: Decodable, Identifiable, Hashable {
            let membershipId: String
            let displayName: String
            var id: String { membershipId }
        }
        let businessId: String
        let name: String
        let role: String
        let openTickets: Int
        let pairedDevices: Int
        let locations: Int
        let canHandTo: [Person]

        var id: String { businessId }
        var isOwned: Bool { role == "owner" }
    }

    let restaurants: [Restaurant]
    let hasPassword: Bool
    let emailConfirmed: Bool

    var owned: [Restaurant] { restaurants.filter(\.isOwned) }
    var workedAt: [Restaurant] { restaurants.filter { !$0.isOwned } }
}

struct AccountDeleted: Decodable {
    let deleted: Bool
}

/// What happens to each restaurant the person owns. Nothing is chosen for them.
struct DeletionPlan: Equatable {
    enum Choice: Hashable {
        case close
        case handOver(membershipId: String)
    }

    private(set) var choices: [String: Choice] = [:]

    subscript(businessId: String) -> Choice? {
        get { choices[businessId] }
        set { choices[businessId] = newValue }
    }

    /// The first restaurant nobody has decided about yet.
    func undecided(in preview: DeletionPreview) -> DeletionPreview.Restaurant? { preview.owned.first { choices[$0.businessId] == nil } }

    /// Keeps the decisions that still hold after the restaurants changed: one that was given up, or a
    /// manager who has left, is decided again.
    mutating func keepWhatHolds(in preview: DeletionPreview) {
        choices = choices.filter { businessId, choice in
            guard let restaurant = preview.owned.first(where: { $0.businessId == businessId }) else { return false }
            switch choice {
            case .close: return true
            case let .handOver(membershipId): return restaurant.canHandTo.contains { $0.membershipId == membershipId }
            }
        }
    }

    func json(for preview: DeletionPreview) -> JSONValue {
        .array(preview.owned.compactMap { restaurant in
            switch choices[restaurant.businessId] {
            case .close: return ["businessId": .string(restaurant.businessId), "action": "close"]
            case let .handOver(membershipId):
                return ["businessId": .string(restaurant.businessId), "action": "hand_over", "membershipId": .string(membershipId)]
            case nil: return nil
            }
        })
    }

    /// The restaurants that would close, by name, for the last question.
    func closing(in preview: DeletionPreview) -> [String] { preview.owned.filter { choices[$0.businessId] == .close }.map(\.name) }
}

/// Deletes once, and finds out what happened when the answer is lost: asked again, the ended session
/// says that the account is gone.
@MainActor
enum AccountDeletion {
    static func carryOut(pauses: [Duration] = [.seconds(1), .seconds(3)], _ send: () async throws -> Void) async throws {
        for pause in pauses {
            do {
                return try await once(send)
            } catch let error as APIError where WhoIsHere.mayPass(error) {
                try await Task.sleep(for: pause)
            }
        }
        try await once(send)
    }

    private static func once(_ send: () async throws -> Void) async throws {
        do {
            try await send()
        } catch let error as APIError where error.isAccountDeleted {
            // It was done the time before.
        }
    }
}

// MARK: - People on a shared device

extension DeviceContext {
    /// Somebody else here has the same name: their role is then said along with it.
    func sharesName(_ person: Staff) -> Bool {
        (staff + canUnpair).contains { $0.membershipId != person.membershipId && $0.displayName.caseInsensitiveCompare(person.displayName) == .orderedSame }
    }
}

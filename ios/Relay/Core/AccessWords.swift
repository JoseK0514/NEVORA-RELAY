import Foundation

/// The forms outside the restaurant: a code, a password, an invitation.
enum AccessForm {
    case invitation, passwordCode, password, recovery
}

extension APIError {
    /// The same refusal in words that fit the form it answers. The server's own words name the thing
    /// that was wrong; the person filling in the form also needs to know what to do next. A refusal
    /// not listed here already says that.
    func worded(for form: AccessForm) -> APIError {
        guard case let .server(status, code, _, reasons, retryAfterSeconds) = self, let words = Self.words(code, form, retryAfterSeconds) else { return self }
        return .server(status: status, code: code, message: words, reasons: reasons, retryAfterSeconds: retryAfterSeconds)
    }

    private static func words(_ code: String, _ form: AccessForm, _ wait: Int?) -> String? {
        switch (form, code) {
        case (_, "RATE_LIMITED"):
            guard let wait else { return nil }
            return String(localized: "Too many attempts. Try again in \(Format.duration(seconds: wait + 59)).")
        case (.invitation, "NOT_FOUND"), (.passwordCode, "NOT_FOUND"):
            return String(localized: "That code isn’t right. Check it and try again.")
        case (.passwordCode, "CODE_USED"):
            return String(localized: "This code was already used. If you have just chosen a new password, sign in with it. If not, ask the owner for a new code.")
        case (.passwordCode, "ACCOUNT_NOT_YOURS"):
            return String(localized: "This account is also used at another restaurant, so this code can’t change its password.")
        case (.recovery, "INVALID_RECOVERY_CODE"):
            return String(localized: "That email and recovery code don’t match. Check both. Only your newest code works, and only once. If you have just chosen a new password, sign in with it.")
        case (.invitation, "INVITATION_USED"):
            return String(localized: "This invitation was already used. If it was you, you already have access. If not, ask for a new one.")
        case (.invitation, "INVALID_CREDENTIALS"):
            return String(localized: "This email already has a Relay account with a different password. Enter the one you already use.")
        case (.invitation, "ROLE_DIFFERS"):
            return String(localized: "You have a different role at another location of this restaurant. Ask for an invitation with the same role.")
        default:
            return nil
        }
    }
}

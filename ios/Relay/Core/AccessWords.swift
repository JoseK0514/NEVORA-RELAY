import Foundation

/// The forms outside the restaurant, and those about a person's own account.
enum AccessForm {
    case signIn, signUp, invitation, passwordCode, password, recovery, emailCode, pairing, account
}

extension APIError {
    /// The same refusal in words that fit the form it answers. The server's own words name the thing
    /// that was wrong, in English; the person filling in the form reads their own language and also
    /// needs to know what to do next. A refusal not listed here is shown in the server's words.
    func worded(for form: AccessForm) -> APIError {
        guard case let .server(status, code, _, reasons, retryAfterSeconds) = self,
              let words = Self.words(code, form, retryAfterSeconds) ?? Self.words(code, status) else { return self }
        return .server(status: status, code: code, message: words, reasons: reasons, retryAfterSeconds: retryAfterSeconds)
    }

    private static func words(_ code: String, _ form: AccessForm, _ wait: Int?) -> String? {
        switch (form, code) {
        case (_, "RATE_LIMITED"):
            guard let wait else { return nil }
            return String(localized: "Too many attempts. Try again in \(Format.duration(seconds: wait + 59)).")
        case (.invitation, "NOT_FOUND"), (.passwordCode, "NOT_FOUND"), (.pairing, "NOT_FOUND"):
            return String(localized: "That code isn’t right. Check it and try again.")
        case (.pairing, "PAIRING_CODE_EXPIRED"), (.pairing, "PAIRING_CODE_USED"):
            return String(localized: "This pairing code no longer works. Ask a manager for a new one.")
        case (.passwordCode, "CODE_USED"):
            return String(localized: "This code was already used. If you have just chosen a new password, sign in with it. If not, ask the owner for a new code.")
        case (.passwordCode, "CODE_EXPIRED"):
            return String(localized: "This code no longer works. Ask the owner for a new one.")
        case (.passwordCode, "ACCOUNT_NOT_YOURS"):
            return String(localized: "This account is also used at another restaurant, so this code can’t change its password.")
        case (.recovery, "INVALID_RECOVERY_CODE"):
            return String(localized: "That email and recovery code don’t match. Check both. Only your newest code works, and only once. If you have just chosen a new password, sign in with it.")
        case (.recovery, "OWNERS_ONLY"):
            return String(localized: "Recovery codes are for owners. Ask the owner of the restaurant for a password code.")
        case (.invitation, "INVITATION_USED"):
            return String(localized: "This invitation was already used. If it was you, you already have access. If not, ask for a new one.")
        case (.invitation, "INVITATION_EXPIRED"), (.invitation, "INVITATION_REVOKED"):
            return String(localized: "This invitation no longer works. Ask for a new one.")
        case (.invitation, "INVALID_CREDENTIALS"):
            return String(localized: "This email already has a Relay account with a different password. Enter the one you already use.")
        case (.invitation, "ACCOUNT_IN_USE"):
            return String(localized: "This account is still in use, so it needs the password you already have. If you forgot it, go back and tap “Forgot password?”.")
        case (.invitation, "NO_PASSWORD"):
            return String(localized: "Your account has no password yet. Sign in with an emailed code, create one under My account, then accept the invitation.")
        case (.invitation, "ALREADY_MEMBER"):
            return String(localized: "You already own this restaurant. Sign in instead.")
        case (.invitation, "ROLE_DIFFERS"):
            return String(localized: "You have a different role at another location of this restaurant. Ask for an invitation with the same role.")
        case (.signIn, "INVALID_CREDENTIALS"):
            return String(localized: "That email and password don’t match an account. Check both and try again.")
        case (.signUp, "EMAIL_IN_USE"):
            return String(localized: "This email already has a Relay account. Go back and sign in.")
        case (.emailCode, "CODE_EXPIRED"):
            return String(localized: "That code no longer works. Send a new one.")
        default:
            return nil
        }
    }

    /// Said the same way on every form.
    private static func words(_ code: String, _ status: Int) -> String? {
        switch code {
        case "INVALID_CODE": return String(localized: "That code isn’t right. Check the newest message and try again.")
        case "INVALID_EMAIL": return String(localized: "That doesn’t look like an email address. Check it and try again.")
        case "SAME_EMAIL": return String(localized: "That is already your email.")
        case "WRONG_PASSWORD": return String(localized: "That password isn’t right. Try again.")
        case "SAME_PASSWORD": return String(localized: "Choose a password different from the current one.")
        case "PASSWORD_CHANGED": return String(localized: "Your password was changed a moment ago. Try again with the new one.")
        case "INVALID_PIN" where status == 422: return String(localized: "Choose another PIN: 4 to 8 digits, and not a row such as 1234 or 1111.")
        case "PIN_REQUIRED" where status == 422: return String(localized: "Your work needs a PIN. Choose one, then accept again.")
        case "WEAK_PASSWORD": return String(localized: "That password is too short. Choose a longer one.")
        case "NO_PASSWORD": return String(localized: "Your account has no password yet. Use a code by email.")
        case "HAS_PASSWORD": return String(localized: "Your account already has a password.")
        case "EMAIL_CONFIRMED": return String(localized: "Your email is already confirmed.")
        case "EMAIL_NOT_CONFIRMED": return String(localized: "Confirm your email first, under My account.")
        case "EMAIL_NOT_AVAILABLE": return String(localized: "Relay can’t send email right now. Use your password or a recovery code.")
        case "OWNERS_ONLY": return String(localized: "Recovery codes are for owners. If you forget your password, ask the owner for a password code.")
        case "RESTAURANTS_CHANGED": return String(localized: "Your restaurants changed meanwhile. Check your choices and try again.")
        default: return nil
        }
    }
}

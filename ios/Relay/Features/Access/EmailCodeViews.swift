import SwiftUI

/// A code was asked for, and the screen to enter it opens.
struct CodeStep: Identifiable, Hashable {
    let email: String
    let challenge: EmailChallenge
    var id: String { challenge.challengeId }

    static func == (lhs: CodeStep, rhs: CodeStep) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// Six digits from a message. They can be typed, pasted or filled in by iOS, and go off by themselves
/// once all six are there. The same screen for every code Relay sends; with `minimumPassword` a new
/// password is chosen along with it.
struct EmailCodeView: View {
    let email: String
    let purpose: EmailCodeUse
    var title = String(localized: "Enter the code")
    var minimumPassword: Int?
    var button = String(localized: "Continue")
    var destructive = false
    /// Asked before the code is sent, where that cannot be taken back.
    var confirm: (() async -> Bool)?
    /// Going back to where the address is typed. Left out when it cannot be another one.
    var otherEmail: (() -> Void)?
    /// Left out when asking again takes more than a tap.
    let again: (() async throws -> EmailChallenge)?
    let send: (_ challenge: String, _ code: String, _ password: String) async throws -> Void

    @State private var challenges: EmailChallenges
    @State private var wait: Wait
    @State private var now = Date()
    @State private var code = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var passwordProblem: String?
    @State private var sentAgain = false
    @State private var sending = false
    @State private var asking = false
    @FocusState private var focus: Field?
    @Environment(\.dynamicTypeSize) private var textSize

    private enum Field { case code, password }

    init(step: CodeStep, purpose: EmailCodeUse, title: String = String(localized: "Enter the code"), minimumPassword: Int? = nil,
         button: String = String(localized: "Continue"), destructive: Bool = false, confirm: (() async -> Bool)? = nil, otherEmail: (() -> Void)? = nil,
         again: (() async throws -> EmailChallenge)?, send: @escaping (_ challenge: String, _ code: String, _ password: String) async throws -> Void) {
        email = step.email
        self.purpose = purpose
        self.title = title
        self.minimumPassword = minimumPassword
        self.button = button
        self.destructive = destructive
        self.confirm = confirm
        self.otherEmail = otherEmail
        self.again = again
        self.send = send
        _challenges = State(initialValue: EmailChallenges(step.challenge))
        _wait = State(initialValue: Wait(seconds: step.challenge.resendAfterSeconds, from: Date()))
    }

    var body: some View {
        Form {
            FormSection {
                TextField("6-digit code", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .font(.title2.monospacedDigit())
                    .focused($focus, equals: .code)
                    .accessibilityIdentifier("code-field")
            } header: {
                if !textSize.isAccessibilitySize { sentTo.formIntroduction() }
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    if let problem {
                        FieldProblem(text: problem, identifier: "code-problem")
                    } else if sentAgain {
                        Text("We sent a new code.").accessibilityIdentifier("code-sent-again")
                    }
                    // Above the field, very large text would push the field under the keyboard.
                    if textSize.isAccessibilitySize { sentTo }
                    if problem == nil, !sentAgain {
                        Text("It works once, for 10 minutes. If nothing arrives, look in the spam folder.")
                    }
                }
            }
            if let minimumPassword {
                FormSection {
                    SecureField("New password", text: $password)
                        .credentialType(.newPassword)
                        .focused($focus, equals: .password)
                        .submitLabel(.done)
                        .onSubmit { Task { await submit() } }
                        .accessibilityIdentifier("code-password")
                } footer: {
                    if let passwordProblem {
                        FieldProblem(text: passwordProblem, identifier: "code-password-problem")
                    } else {
                        Text("At least \(minimumPassword) characters. You are signed out on your other devices.")
                    }
                }
            }
            FormSection {
                ActionButton(title: button, role: destructive ? .destructive : nil, pending: sending) { Task { await submit() } }
                    .formButton()
                    .accessibilityIdentifier("code-submit")
            }
            FormSection {
                if let again {
                    let left = wait.secondsLeft(now: now)
                    Button { Task { await sendAgain(again) } } label: {
                        Text(left > 0 ? String(localized: "Send a new code in \(Format.duration(seconds: left))") : String(localized: "Send a new code"))
                            .monospacedDigit()
                            .tapRow()
                    }
                    .disabled(left > 0 || asking || sending)
                    .accessibilityIdentifier("code-again")
                }
                if let otherEmail {
                    Button(action: otherEmail) { Text("Use a different email").tapRow() }
                        .disabled(sending)
                        .accessibilityIdentifier("code-other-email")
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        // Not while the answer is on its way: it could no longer be shown.
        .navigationBarBackButtonHidden(sending)
        .onAppear { if code.isEmpty { focus = .code } }
        .onChange(of: code) { _, typed in codeChanged(to: typed) }
        .onChange(of: password) { _, _ in passwordProblem = nil }
        .task(id: wait) {
            now = Date()
            while wait.secondsLeft(now: now) > 0 {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                now = Date()
            }
        }
    }

    private var sentTo: some View {
        Text(purpose.sent(to: Format.email(email)))
            .accessibilityLabel(Text(verbatim: purpose.sent(to: email)))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("code-sent-to")
    }

    private func codeChanged(to typed: String) {
        let digits = EmailCode.digits(in: typed)
        // Spaces and dashes of a pasted code are taken out. That comes back here with the digits alone.
        guard digits == typed else { return code = digits }
        guard !digits.isEmpty else { return }
        problem = nil
        guard EmailCode.isComplete(digits) else { return }
        if minimumPassword == nil {
            Task { await submit() }
        } else if password.isEmpty {
            focus = .password
        }
    }

    private func submit() async {
        guard !sending else { return }
        guard EmailCode.isComplete(code) else { return codeRefused(String(localized: "Enter the 6 digits from the message.")) }
        if let minimumPassword, password.count < minimumPassword { return passwordRefused(String(localized: "Use at least \(minimumPassword) characters for the password.")) }
        // The keyboard stays until the answer: a refused code is typed again at once.
        sending = true
        defer { sending = false }
        if let confirm, await !confirm() { return }
        problem = nil
        let code = code
        // The page that comes in after signing in must not find the keyboard still up.
        if purpose.signsIn { focus = nil }
        do {
            try await challenges.use { try await send($0, code, password) }
            focus = nil
        } catch let error as APIError {
            // The screen the app moves to says that the session ended.
            if error.isSessionEnded || error.isLocked { return }
            let message = error.worded(for: .emailCode).message
            switch error.code {
            case "INVALID_CODE", "CODE_EXPIRED":
                self.code = ""
                codeRefused(message)
            case "WEAK_PASSWORD", "SAME_PASSWORD": passwordRefused(message)
            default:
                problem = message
                focus = .code
                announce(message)
            }
        } catch is CancellationError {
            // Said elsewhere, or given up.
        } catch {
            problem = error.userMessage
            focus = .code
            announce(error.userMessage)
        }
    }

    private func codeRefused(_ message: String) {
        problem = message
        focus = .code
        announce(message)
    }

    private func passwordRefused(_ message: String) {
        passwordProblem = message
        focus = .password
        announce(message)
    }

    private func sendAgain(_ again: () async throws -> EmailChallenge) async {
        guard !asking else { return }
        asking = true
        defer { asking = false }
        do {
            let next = try await again()
            challenges.add(next)
            wait = Wait(seconds: next.resendAfterSeconds, from: Date())
            problem = nil
            code = ""
            sentAgain = true
            focus = .code
            announce(String(localized: "We sent a new code."))
        } catch {
            if error is CancellationError { return }
            if let seconds = (error as? APIError)?.retryAfterSeconds { wait = Wait(seconds: seconds, from: Date()) }
            problem = error.userMessage
            announce(error.userMessage)
        }
    }
}

/// Where the address is typed before a code is sent to it: to sign in, or for a new password.
struct AskForCodeView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let purpose: EmailCodeUse
    @State var email: String
    @State private var problem: String?
    @State private var step: CodeStep?
    @FocusState private var typing: Bool

    private var isSignIn: Bool { purpose == .signIn }

    var body: some View {
        Form {
            FormSection {
                EmailField(text: $email, identifier: "code-email")
                    .focused($typing)
                    .submitLabel(.continue)
                    .onSubmit { Task { await ask() } }
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "code-email-problem")
                } else {
                    Text(isSignIn
                        ? String(localized: "We send a 6-digit code to it.")
                        : String(localized: "We send a 6-digit code to it. With the code you choose a new password."))
                }
            }
            if isSignIn { KeepSignedInSection() }
            FormSection {
                ActionButton(title: String(localized: "Send code"), pending: runner.isPending("ask")) { Task { await ask() } }
                    .formButton()
                    .accessibilityIdentifier("code-send")
            } footer: {
                Text("It must be an email you confirmed in Relay.")
            }
        }
        .navigationTitle(isSignIn ? String(localized: "Email me a code") : String(localized: "New password by email"))
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onAppear { if email.isEmpty { typing = true } }
        .onChange(of: email) { _, _ in problem = nil }
        .navigationDestination(item: $step) { step in
            EmailCodeView(step: step, purpose: purpose, title: isSignIn ? String(localized: "Enter the code") : String(localized: "New password"),
                          minimumPassword: isSignIn ? nil : model.minimumPasswordLength,
                          button: isSignIn ? String(localized: "Sign in") : String(localized: "Save and sign in"),
                          otherEmail: { self.step = nil },
                          again: { try await request(step.email) },
                          send: { challenge, code, password in
                              if isSignIn {
                                  try await model.signIn(challenge: challenge, code: code)
                              } else {
                                  try await model.newPassword(password, challenge: challenge, code: code)
                              }
                          })
        }
    }

    private func request(_ email: String) async throws -> EmailChallenge {
        isSignIn ? try await model.askForSignInCode(email: email) : try await model.askForPasswordCode(email: email)
    }

    private func ask() async {
        guard Typed.isEmail(email) else {
            let words = Typed.emailProblem(email)
            problem = words
            typing = true
            return announce(words)
        }
        let email = email
        await runner.run("ask") {
            do {
                step = CodeStep(email: email, challenge: try await request(email))
            } catch let error as APIError where error.code == "INVALID_EMAIL" {
                problem = error.message
                typing = true
                announce(error.message)
                throw CancellationError()
            }
        }
    }
}

/// Longer than a working day only when the person says so, on a device that is theirs. A paired device
/// never has it, and neither does a server that does not know it.
struct KeepSignedInSection: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        if let days = model.meta?.trustedDeviceDays, !model.isPaired {
            FormSection {
                Toggle(isOn: $model.keepSignedIn) {
                    Text(UIDevice.current.userInterfaceIdiom == .pad ? String(localized: "Keep me signed in on this iPad") : String(localized: "Keep me signed in on this iPhone"))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier("keep-signed-in")
            } footer: {
                Text("For \(days) days. Not on a shared device.")
            }
        }
    }
}

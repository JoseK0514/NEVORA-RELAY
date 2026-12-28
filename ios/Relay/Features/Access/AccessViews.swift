import SwiftUI

/// First screen on a device that is neither signed in nor paired.
struct WelcomeView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var email = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var legalPage: LegalPage?
    @FocusState private var focus: Field?
    @State private var emailFrame = CGRect.null
    @State private var passwordFrame = CGRect.null

    private enum Field { case email, password }

    enum Route: Hashable {
        case signUp, invitation, pair, emailCode, forgotPassword
    }

    var body: some View {
        NavigationStack {
            Form {
                NoticeSection()
                FormSection {
                    RelayMark(size: 72)
                        .frame(maxWidth: .infinity)
                        .formButton()
                }
                FormSection {
                    EmailField(text: $email, identifier: "signin-email")
                        .focused($focus, equals: .email)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { emailFrame = $0 }
                        .submitLabel(.next)
                        .onSubmit { focus = .password }
                    SecureField("Password", text: $password)
                        .credentialType(.password)
                        .focused($focus, equals: .password)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { passwordFrame = $0 }
                        .submitLabel(.go)
                        .onSubmit { signIn() }
                        .accessibilityIdentifier("signin-password")
                } header: {
                    Text("Sign in")
                } footer: {
                    if let problem {
                        FieldProblem(text: problem, identifier: "signin-problem")
                    } else {
                        Text("For owners and managers. Kitchen staff unlock a paired device with a PIN.")
                    }
                }
                KeepSignedInSection()
                FormSection {
                    ActionButton(title: String(localized: "Sign in"), pending: runner.isPending("signin"), action: signIn)
                        .formButton()
                        .accessibilityIdentifier("signin-submit")
                }
                FormSection {
                    if model.sendsEmail {
                        NavigationLink(value: Route.emailCode) {
                            Label("Email me a code", systemImage: "envelope")
                        }
                        .accessibilityIdentifier("go-email-code")
                    }
                    NavigationLink(value: Route.forgotPassword) {
                        Label("Forgot password?", systemImage: "key")
                    }
                    .accessibilityIdentifier("go-forgot-password")
                }
                FormSection("New here?") {
                    if model.meta?.allowsSignUp == true {
                        NavigationLink(value: Route.signUp) {
                            Label("Set up a restaurant", systemImage: "building.2")
                        }
                        .accessibilityIdentifier("go-signup")
                    }
                    NavigationLink(value: Route.invitation) {
                        Label("I have an invitation code", systemImage: "envelope.open")
                    }
                    .accessibilityIdentifier("go-invitation")
                    NavigationLink(value: Route.pair) {
                        Label("Pair this device with a kitchen", systemImage: "ipad.and.iphone")
                    }
                    .accessibilityIdentifier("go-pair")
                }
                AboutSection(page: $legalPage)
            }
            .scrollDismissesKeyboard(.interactively)
            // Listen alongside the form so buttons still work and switching fields keeps the keyboard.
            .simultaneousGesture(SpatialTapGesture(coordinateSpace: .global).onEnded { tap in
                guard focus != nil, !emailFrame.contains(tap.location), !passwordFrame.contains(tap.location) else { return }
                focus = nil
            })
            .legalSheet($legalPage)
            .onChange(of: email) { _, _ in problem = nil }
            .onChange(of: password) { _, now in if !now.isEmpty { problem = nil } }
            .navigationTitle("Relay")
            .toolbar {
                if focus != nil {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Done") { focus = nil }
                            .accessibilityIdentifier("signin-keyboard-done")
                    }
                }
                if let label = model.environmentLabel {
                    ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label) }
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .signUp: SignUpView()
                case .invitation: RedeemInvitationView()
                case .pair: PairDeviceView()
                case .emailCode: AskForCodeView(purpose: .signIn, email: email)
                case .forgotPassword: ForgotPasswordView(email: email)
                }
            }
            .actionFeedback(runner)
        }
    }

    /// The button always answers: with the sign-in, or with what is still missing.
    private func signIn() {
        guard !runner.busy else { return }
        if !Typed.isEmail(email) { return refuse(Typed.emailProblem(email), .email) }
        if password.isEmpty { return refuse(String(localized: "Enter your password."), .password) }
        // The keyboard is gone before Today comes in.
        focus = nil
        problem = nil
        Task {
            await runner.run("signin") {
                do {
                    try await model.signIn(email: email, password: password)
                } catch let error as APIError where error.isWrongSecret {
                    password = ""
                    refuse(error.message, .password)
                    throw CancellationError()
                }
            }
        }
    }

    private func refuse(_ words: String, _ field: Field) {
        problem = words
        focus = field
        announce(words)
    }
}

/// Every way back in, in plain words, on one screen. Each one says who it is for.
struct ForgotPasswordView: View {
    @EnvironmentObject private var model: AppModel
    let email: String

    enum Way: Hashable {
        case email, recoveryCode, ownersCode
    }

    var body: some View {
        List {
            FormSection {
                if model.sendsEmail {
                    NavigationLink(value: Way.email) {
                        ExplainedRow(title: String(localized: "Get a code by email"), about: String(localized: "If you confirmed your email in Relay."))
                    }
                    .accessibilityIdentifier("go-password-email")
                }
                NavigationLink(value: Way.recoveryCode) {
                    ExplainedRow(title: String(localized: "Use my recovery code"), about: String(localized: "For owners. The code you saved when you made your account."))
                }
                .accessibilityIdentifier("go-recovery-code")
                NavigationLink(value: Way.ownersCode) {
                    ExplainedRow(title: String(localized: "I have a code from the owner"), about: String(localized: "For managers. The owner makes it under Setup, then Team."))
                }
                .accessibilityIdentifier("go-password-code")
            } header: {
                Text("How do you want to choose a new password?").formIntroduction()
            }
            FormSection("Lost your recovery code?") {
                VStack(alignment: .leading, spacing: 10) {
                    if model.sendsEmail {
                        Text("If you confirmed your email, get a code by email instead.")
                        Text("If Relay is still signed in on another device, open Setup there, then My account, and confirm your email. Then a code by email works here.")
                    } else {
                        Text("If Relay is still signed in on another device and you know your password, open Setup there, then My account, and make a new code.")
                    }
                    Text("Otherwise nobody can look the code up or open the account for you.")
                }
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("recovery-code-lost")
            }
        }
        .navigationTitle("Forgot password")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: Way.self) { way in
            switch way {
            case .email: AskForCodeView(purpose: .newPassword, email: email)
            case .recoveryCode: UseRecoveryCodeView(email: email)
            case .ownersCode: ResetPasswordView()
            }
        }
    }
}

struct SignUpView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var step: CodeStep?
    @State private var legalPage: LegalPage?
    @FocusState private var focus: Field?

    private enum Field { case name, email, password }
    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            FormSection {
                TextField("Your name", text: $name)
                    .credentialType(.name)
                    .focused($focus, equals: .name)
                    .submitLabel(.next)
                    .onSubmit { focus = .email }
                    .accessibilityIdentifier("signup-name")
                EmailField(text: $email, identifier: "signup-email")
                    .focused($focus, equals: .email)
                    .submitLabel(.next)
                    .onSubmit { focus = .password }
                SecureField("Password", text: $password)
                    .credentialType(.newPassword)
                    .focused($focus, equals: .password)
                    .submitLabel(.done)
                    .onSubmit { signUp() }
                    .accessibilityIdentifier("signup-password")
            } header: {
                Text("Owner account")
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "signup-problem")
                } else {
                    Text("Use at least \(model.minimumPasswordLength) characters. Next you’ll name the restaurant and its first location.")
                }
            }
            FormSection {
                ActionButton(title: String(localized: "Create account"), pending: runner.isPending("signup"), disabled: runner.busy, action: signUp)
                    .formButton()
                    .accessibilityIdentifier("signup-submit")
            }
            if model.sendsEmail {
                FormSection {
                    Button(action: signUpByEmail) { Text("Sign up without a password").tapRow() }
                        .disabled(runner.busy)
                        .accessibilityIdentifier("signup-by-email")
                } footer: {
                    Text("Relay emails you a code each time you sign in. You can create a password later.")
                }
            }
            AcceptingTerms(page: $legalPage)
        }
        .legalSheet($legalPage)
        .navigationTitle("Set up a restaurant")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: name + email + password) { _, _ in problem = nil }
        .navigationDestination(item: $step) { step in
            EmailCodeView(step: step, purpose: .signUp, button: String(localized: "Create account"), otherEmail: { self.step = nil },
                          again: { try await model.askForSignUpCode(name: cleanName, email: step.email) },
                          send: { challenge, code, _ in try await model.signUp(challenge: challenge, code: code) })
        }
    }

    /// The name and the address are needed either way. Says what is missing, and answers whether nothing is.
    private func hasNameAndEmail() -> Bool {
        if cleanName.isEmpty {
            refuse(String(localized: "Enter your name."), .name)
        } else if !Typed.isEmail(email) {
            refuse(Typed.emailProblem(email), .email)
        } else {
            return true
        }
        return false
    }

    private func signUp() {
        guard !runner.busy, hasNameAndEmail() else { return }
        guard password.count >= model.minimumPasswordLength else {
            return refuse(String(localized: "Use at least \(model.minimumPasswordLength) characters for the password."), .password)
        }
        focus = nil
        Task {
            await runner.run("signup") {
                do {
                    try await model.signUp(name: cleanName, email: email, password: password)
                } catch let error as APIError where error.code == "EMAIL_IN_USE" || error.code == "INVALID_EMAIL" {
                    refuse(error.message, .email)
                    throw CancellationError()
                }
            }
        }
    }

    private func signUpByEmail() {
        guard !runner.busy, hasNameAndEmail() else { return }
        focus = nil
        let email = email
        Task {
            await runner.run("signup-code") { step = CodeStep(email: email, challenge: try await model.askForSignUpCode(name: cleanName, email: email)) }
        }
    }

    private func refuse(_ words: String, _ field: Field) {
        problem = words
        focus = field
        announce(words)
    }
}

/// Accepting an invitation. Whoever has no account yet chooses a password; whoever worked here before
/// uses the one they have. That choice comes first, because it changes what the password means.
/// No message is sent: the code is handed over by whoever created the invitation.
struct RedeemInvitationView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""
    @State private var workedBefore = false
    @State private var forgotOld = false
    @State private var password = ""
    @State private var pin = ""
    @State private var accepted: RedeemResponse?
    @State private var problem: Problem?
    @FocusState private var focus: Field?

    private enum Field { case code, password, pin }
    private struct Problem: Equatable {
        let field: Field
        let words: String
    }

    private var choosesPassword: Bool { !workedBefore || forgotOld }

    var body: some View {
        Form {
            if let accepted {
                FormSection {
                    Label("Invitation accepted", systemImage: "checkmark.circle.fill")
                        .foregroundStyle(Color.statusGood)
                        .accessibilityIdentifier("invitation-accepted")
                    Text("\(accepted.displayName), you’re set up as \(Format.role(accepted.role)). Your work happens on a kitchen device: open Relay there, choose your name and enter your PIN.")
                }
            } else {
                FormSection {
                    TextField("Invitation code", text: $code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                        .focused($focus, equals: .code)
                        .accessibilityIdentifier("invite-code")
                } footer: {
                    help(.code, "invite-code-problem", String(localized: "Ask the person who invited you for the code. It works once and expires."))
                }
                FormSection {
                    Toggle("I worked here before", isOn: $workedBefore)
                        .accessibilityIdentifier("invite-worked-before")
                    if workedBefore {
                        Toggle("I forgot my password", isOn: $forgotOld)
                            .accessibilityIdentifier("invite-new-password")
                    }
                } footer: {
                    Text("Also turn it on if you use Relay at another restaurant.")
                }
                FormSection {
                    // One field, so that what is typed stays when the choice above changes.
                    SecureField(passwordLabel, text: $password)
                        .credentialType(choosesPassword ? .newPassword : .password)
                        .focused($focus, equals: .password)
                        .accessibilityIdentifier("invite-password")
                } footer: {
                    help(.password, "invite-password-problem", passwordHelp)
                }
                FormSection {
                    SecureField("PIN (4 to 8 digits)", text: $pin)
                        .keyboardType(.numberPad)
                        .focused($focus, equals: .pin)
                        .accessibilityIdentifier("invite-pin")
                } footer: {
                    help(.pin, "invite-pin-problem",
                         String(localized: "Kitchen and pass staff need a PIN: it unlocks the shared kitchen devices as you. Managers can leave it empty."))
                }
                FormSection {
                    ActionButton(title: String(localized: "Accept invitation"), pending: runner.isPending("redeem"), action: accept)
                        .formButton()
                        .accessibilityIdentifier("invite-submit")
                }
            }
        }
        .navigationTitle("Invitation")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: code) { _, _ in solved(.code) }
        .onChange(of: password) { _, _ in solved(.password) }
        .onChange(of: workedBefore) { _, now in if !now { forgotOld = false } }
        .onChange(of: pin) { _, now in
            // A pasted PIN with letters or spaces says so at once, and not only after sending it.
            guard let words = Typed.pinProblem(now) else { return solved(.pin) }
            if problem?.words != words { announce(words) }
            problem = Problem(field: .pin, words: words)
        }
    }

    private var passwordLabel: String {
        guard workedBefore else { return String(localized: "Choose a password") }
        return forgotOld ? String(localized: "New password") : String(localized: "Password you already use")
    }

    private var passwordHelp: String {
        guard workedBefore else { return String(localized: "At least \(model.minimumPasswordLength) characters.") }
        return forgotOld
            ? String(localized: "At least \(model.minimumPasswordLength) characters. It replaces the old one. This works only if you no longer have access at any restaurant.")
            : String(localized: "The one you sign in to Relay with.")
    }

    @ViewBuilder private func help(_ field: Field, _ identifier: String, _ text: String) -> some View {
        if let problem, problem.field == field {
            FieldProblem(text: problem.words, identifier: identifier)
        } else {
            Text(text)
        }
    }

    private func solved(_ field: Field) { if problem?.field == field { problem = nil } }

    private func refuse(_ words: String, _ field: Field) {
        problem = Problem(field: field, words: words)
        focus = field
        announce(words)
    }

    private func accept() {
        guard !runner.busy else { return }
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        if code.count < 6 { return refuse(String(localized: "Enter the invitation code."), .code) }
        if choosesPassword, password.count < model.minimumPasswordLength {
            return refuse(String(localized: "Use at least \(model.minimumPasswordLength) characters for the password."), .password)
        }
        if password.isEmpty { return refuse(String(localized: "Enter your password."), .password) }
        if !pin.isEmpty, !Typed.isPin(pin) { return refuse(Typed.pinProblem(pin) ?? String(localized: "A PIN has 4 to 8 digits."), .pin) }
        focus = nil
        problem = nil
        Task {
            await runner.run("redeem") {
                do {
                    let response = try await model.redeemInvitation(code: code, password: password, pin: pin.isEmpty ? nil : pin, newPassword: workedBefore && forgotOld)
                    if response.token == nil { accepted = response }
                } catch let error as APIError {
                    // Said where it is put right. Everything typed stays.
                    switch error.code {
                    case "PIN_REQUIRED", "INVALID_PIN": refuse(error.message, .pin)
                    case "WEAK_PASSWORD", "ACCOUNT_IN_USE": refuse(error.message, .password)
                    case "INVALID_CREDENTIALS":
                        workedBefore = true
                        refuse(error.message, .password)
                    case "NOT_FOUND", "INVITATION_USED", "INVITATION_EXPIRED", "INVITATION_REVOKED": refuse(error.message, .code)
                    default: throw error
                    }
                    throw CancellationError()
                }
            }
        }
    }
}

/// The team's way back in. The owner makes the code in Team and gives it to them in person; nothing is sent.
struct ResetPasswordView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var passwordProblem: String?
    @FocusState private var focus: Field?

    private enum Field { case code, password }
    private var cleanCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            FormSection {
                TextField("Password code", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
                    .focused($focus, equals: .code)
                    .accessibilityIdentifier("reset-code")
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "reset-problem")
                } else {
                    Text("The owner of the restaurant makes the code under Setup, then Team, and gives it to you in person. It works once, for one hour.")
                }
            }
            FormSection {
                SecureField("New password", text: $password)
                    .credentialType(.newPassword)
                    .focused($focus, equals: .password)
                    .accessibilityIdentifier("reset-password")
            } footer: {
                NewPasswordHelp(problem: passwordProblem, identifier: "reset-password-problem")
            }
            FormSection {
                ActionButton(title: String(localized: "Save and sign in"), pending: runner.isPending("reset"), action: save)
                    .formButton()
                    .accessibilityIdentifier("reset-submit")
            }
        }
        .navigationTitle("New password")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: code) { _, _ in problem = nil }
        .onChange(of: password) { _, _ in passwordProblem = nil }
    }

    private func save() {
        guard !runner.busy else { return }
        if cleanCode.count < 6 { return refuse(String(localized: "Enter the code from the owner.")) }
        if password.count < model.minimumPasswordLength {
            let words = String(localized: "Use at least \(model.minimumPasswordLength) characters for the password.")
            passwordProblem = words
            focus = .password
            return announce(words)
        }
        focus = nil
        Task {
            await runner.run("reset") {
                do {
                    try await model.resetPassword(code: cleanCode, password: password)
                } catch let error as APIError where ["NOT_FOUND", "CODE_USED", "CODE_EXPIRED"].contains(error.code) {
                    refuse(error.message)
                    throw CancellationError()
                }
            }
        }
    }

    private func refuse(_ words: String) {
        problem = words
        focus = .code
        announce(words)
    }
}

/// What a new password needs and does, or what is wrong with the one typed.
struct NewPasswordHelp: View {
    @EnvironmentObject private var model: AppModel
    let problem: String?
    let identifier: String

    var body: some View {
        if let problem {
            FieldProblem(text: problem, identifier: identifier)
        } else {
            Text("At least \(model.minimumPasswordLength) characters. You are signed out on your other devices.")
        }
    }
}

/// An owner has nobody to ask for a code, and uses the one they saved when they made the account.
struct UseRecoveryCodeView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State var email: String
    @State private var code = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var passwordProblem: String?
    @FocusState private var focus: Field?

    private enum Field { case email, code, password }
    private var cleanCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            FormSection {
                EmailField(text: $email, identifier: "recover-email")
                    .focused($focus, equals: .email)
                TextField("Recovery code", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
                    .focused($focus, equals: .code)
                    .accessibilityIdentifier("recover-code")
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "recover-problem")
                } else {
                    Text("Use the newest code Relay gave you. Earlier ones no longer work. It works once, and you’ll get a new one to save.")
                }
            }
            FormSection {
                SecureField("New password", text: $password)
                    .credentialType(.newPassword)
                    .focused($focus, equals: .password)
                    .accessibilityIdentifier("recover-password")
            } footer: {
                NewPasswordHelp(problem: passwordProblem, identifier: "recover-password-problem")
            }
            FormSection {
                ActionButton(title: String(localized: "Save and sign in"), pending: runner.isPending("recover"), action: save)
                    .formButton()
                    .accessibilityIdentifier("recover-submit")
            }
        }
        .navigationTitle("Recovery code")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: email + code) { _, _ in problem = nil }
        .onChange(of: password) { _, _ in passwordProblem = nil }
    }

    private func save() {
        guard !runner.busy else { return }
        if !Typed.isEmail(email) { return refuse(Typed.emailProblem(email), .email) }
        if cleanCode.count < 6 { return refuse(String(localized: "Enter your recovery code."), .code) }
        if password.count < model.minimumPasswordLength {
            let words = String(localized: "Use at least \(model.minimumPasswordLength) characters for the password.")
            passwordProblem = words
            focus = .password
            return announce(words)
        }
        focus = nil
        Task {
            await runner.run("recover") {
                do {
                    try await model.recover(email: email, code: cleanCode, password: password)
                } catch let error as APIError where error.code == "INVALID_RECOVERY_CODE" || error.code == "OWNERS_ONLY" {
                    refuse(error.message, .code)
                    throw CancellationError()
                }
            }
        }
    }

    private func refuse(_ words: String, _ field: Field) {
        problem = words
        focus = field
        announce(words)
    }
}

/// Shown once, right after the account is made or the last code was used. Only its button goes on.
struct SaveRecoveryCodeView: View {
    let code: String
    @EnvironmentObject private var model: AppModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Text("If you forget your password, this code gets you back in. Nobody can look it up for you, so write it down and keep it somewhere safe, away from this device.")
                        .foregroundStyle(Color.quiet)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    CodeCard(code: code)
                    ShareLink(item: code) {
                        Label("Share code", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .accessibilityIdentifier("share-recovery-code")
                    Text("It’s shown only now. You can make a new one under Setup, then My account.")
                        .font(.footnote)
                        .foregroundStyle(Color.quiet)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    ActionButton(title: String(localized: "I saved it"), pending: false, disabled: false) { model.recoveryCodeSaved() }
                        .accessibilityIdentifier("recovery-saved")
                }
                .padding()
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("Save your recovery code")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// Pairing ties this device to one location with a purpose (a station, the pass, or management).
struct PairDeviceView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""
    @State private var problem: String?
    @FocusState private var typing: Bool

    var body: some View {
        Form {
            FormSection {
                TextField("Pairing code", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
                    .focused($typing)
                    .accessibilityIdentifier("pair-code")
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "pair-problem")
                } else {
                    Text("A manager creates a pairing code under Devices. It works once and expires after a few minutes.")
                }
            }
            FormSection {
                ActionButton(title: String(localized: "Pair this device"), pending: runner.isPending("pair"), action: pair)
                    .formButton()
                    .accessibilityIdentifier("pair-submit")
            }
        }
        .navigationTitle("Pair device")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: code) { _, _ in problem = nil }
    }

    private func pair() {
        guard !runner.busy else { return }
        let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard code.count >= 6 else { return refuse(String(localized: "Enter the pairing code.")) }
        typing = false
        Task {
            await runner.run("pair") {
                do {
                    try await model.pairDevice(code: code)
                } catch let error as APIError where ["NOT_FOUND", "PAIRING_CODE_USED", "PAIRING_CODE_EXPIRED"].contains(error.code) {
                    refuse(error.message)
                    throw CancellationError()
                }
            }
        }
    }

    private func refuse(_ words: String) {
        problem = words
        typing = true
        announce(words)
    }
}

/// A paired device at rest: staff choose their name and enter their own PIN.
struct DeviceUnlockView: View {
    @EnvironmentObject private var model: AppModel
    @State private var selected: DeviceContext.Staff?
    @State private var busy = false
    @State private var removingPairing = false

    var body: some View {
        NavigationStack {
            Group {
                if let selected {
                    PinEntry(person: selected, busy: $busy, chooseOther: { self.selected = nil })
                } else {
                    people
                }
            }
            .navigationTitle("Locked")
            // The keys need the room of the large title.
            .navigationBarTitleDisplayMode(selected == nil ? .automatic : .inline)
            .toolbar {
                if let label = model.environmentLabel {
                    ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label) }
                }
            }
            .sheet(isPresented: $removingPairing) {
                RemovePairingSheet(people: model.deviceContext?.canUnpair ?? [])
            }
        }
    }

    private var people: some View {
        List {
            NoticeSection()
            if let context = model.deviceContext {
                FormSection {
                    ValueRow(label: String(localized: "Restaurant"), value: context.businessName)
                    ValueRow(label: String(localized: "Location"), value: context.locationName)
                    ValueRow(label: String(localized: "This device"), value: deviceSummary(context))
                }
                if context.staff.isEmpty {
                    FormSection {
                        Text("No one can unlock this device yet. A manager needs to invite staff and give them access to this station.")
                            .foregroundStyle(Color.quiet)
                    }
                } else {
                    FormSection("Who’s working?") {
                        ForEach(context.staff) { person in
                            PersonButton(person: person) { selected = person }
                        }
                    }
                }
            } else {
                LoadingState()
            }
            FormSection {
                Button("Remove pairing from this device…", role: .destructive) { removingPairing = true }
                    .frame(minHeight: 44)
                    .disabled(model.deviceContext == nil)
                    .accessibilityIdentifier("forget-device")
            } footer: {
                Text("Needs the PIN of an owner or manager. Removing the pairing signs this device out of the restaurant until it is paired again.")
            }
        }
    }

    private func deviceSummary(_ context: DeviceContext) -> String {
        switch context.device.mode {
        case "station":
            let stations = context.stations.map(\.label).joined(separator: ", ")
            return stations.isEmpty ? context.device.label : "\(context.device.label) · \(stations)"
        case "expediter":
            return "\(context.device.label) · " + String(localized: "Pass")
        default:
            return context.device.label
        }
    }
}

/// Removing a pairing stops a kitchen screen working until a manager pairs it again, and the
/// tablet sits where anyone can reach it. So it takes the PIN of someone who manages devices;
/// the server checks it and removes the device from its own list as well.
struct RemovePairingSheet: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let people: [DeviceContext.Staff]
    @State private var membershipId = ""
    @State private var pin = PinDraft()

    var body: some View {
        FormSheet(title: String(localized: "Remove pairing"), confirmTitle: String(localized: "Remove"),
                  confirmDisabled: membershipId.isEmpty || !pin.canSend, runner: runner, confirm: submit) {
            if people.isEmpty {
                FormSection {
                    Text("No owner or manager has a PIN yet, so the pairing can’t be removed here. An owner or manager can remove this device from their own phone, under Setup, then Devices.")
                        .accessibilityIdentifier("unpair-unavailable")
                }
            } else {
                FormSection("Who is removing it?") {
                    ForEach(people) { person in
                        let chosen = person.membershipId == membershipId
                        Button {
                            membershipId = person.membershipId
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(person.displayName).font(.headline).foregroundStyle(.primary)
                                    Text(Format.role(person.role)).font(.subheadline).foregroundStyle(Color.quiet)
                                }
                                Spacer()
                                if chosen {
                                    Image(systemName: "checkmark").font(.headline).foregroundStyle(Color.accentColor).accessibilityHidden(true)
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                        .accessibilityIdentifier("unpair-person-\(person.displayName)")
                    }
                }
                FormSection {
                    VStack(spacing: 18) {
                        PinDots(pin: pin, identifier: "unpair-pin")
                        PinPad(pin: $pin, paused: runner.busy)
                    }
                    .frame(maxWidth: 360)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                } header: {
                    Text("PIN")
                } footer: {
                    Text("This device stops showing tickets straight away. Anyone using it is signed out, and it must be paired again with a new code.")
                }
            }
        }
        .onAppear { if membershipId.isEmpty, people.count == 1, let only = people.first { membershipId = only.membershipId } }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("unpair") { try await model.removePairing(membershipId: membershipId, pin: pin.digits) }
        if !ok { pin.clear() }
        return ok
    }
}

import SwiftUI

/// The person's own account: who they are, how they get in, where they are signed in, and the end of it.
/// Never on a shared device.
struct MyAccountScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var step: CodeStep?
    @State private var changingEmail = false
    @State private var legalPage: LegalPage?
    @State private var confirmSignOut = false
    /// The restaurant it is opened from, whose PIN is set here. Nil before there is one.
    let workspace: Workspace?

    init(workspace: Workspace? = nil) { self.workspace = workspace }

    var body: some View {
        List {
            if let user = model.session?.user {
                FormSection {
                    ValueRow(label: String(localized: "Name"), value: user.displayName)
                        .accessibilityIdentifier("account-name")
                    if let email = user.email {
                        VStack(alignment: .leading, spacing: 4) {
                            ValueRow(label: String(localized: "Email"), value: Format.email(email), spoken: email)
                            if model.sendsEmail, user.emailConfirmed == false {
                                Text("Not confirmed").font(.footnote).foregroundStyle(Color.statusWarning)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("account-email")
                    }
                    if model.sendsEmail {
                        if user.emailConfirmed == false, let email = user.email {
                            Button { Task { await confirm(email) } } label: { Text("Confirm email").tapRow() }
                                .disabled(runner.busy)
                                .accessibilityIdentifier("account-confirm-email")
                        }
                        // Looks and reads like the rows below. This one is closed from here, because the
                        // screen cannot close itself while the one for the code is on top of it.
                        Button { changingEmail = true } label: {
                            HStack {
                                Text("Change email").foregroundStyle(Color.primary)
                                Spacer(minLength: 8)
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel)).accessibilityHidden(true)
                            }
                            .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("account-change-email")
                    }
                } footer: {
                    if model.sendsEmail, user.emailConfirmed == false {
                        Text("Once it’s confirmed, you can get back in with a code by email.")
                    }
                }
                FormSection {
                    if model.hasPassword {
                        NavigationLink("Change password") { ChangePasswordScreen() }
                            .accessibilityIdentifier("my-password")
                    } else {
                        NavigationLink("Create a password") { CreatePasswordScreen() }
                            .accessibilityIdentifier("my-password")
                    }
                    // Owners only. A manager who forgets the password gets a code from the owner.
                    if user.recoveryCodeSaved != nil {
                        NavigationLink { RecoveryCodeScreen() } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Recovery code")
                                if model.savedRecoveryCode == nil {
                                    Text("Not saved yet. You need it if you forget your password.")
                                        .font(.footnote)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                            .fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityIdentifier("my-recovery-code")
                    }
                    if workspace != nil {
                        NavigationLink("My PIN") { ChangePinScreen() }
                            .accessibilityIdentifier("my-pin")
                    }
                } header: {
                    Text("Getting in")
                }
                FormSection {
                    NavigationLink("Where you’re signed in") { SignInsScreen() }
                        .accessibilityIdentifier("my-sign-ins")
                }
                if !model.isPaired { AppLockSection(lock: model.appLock, account: user.id) }
                if workspace != nil { FormSection { SignOutButton(asking: $confirmSignOut) } }
                FormSection {
                    NavigationLink { DeleteAccountScreen() } label: {
                        Text("Delete account").foregroundStyle(Color.statusCritical)
                    }
                    .accessibilityIdentifier("delete-account")
                }
                AboutSection(page: $legalPage)
            }
        }
        .legalSheet($legalPage)
        .asksToSignOut($confirmSignOut)
        .navigationTitle("My account")
        .actionFeedback(runner)
        .refreshable { await model.reloadSession() }
        .navigationDestination(isPresented: $changingEmail) {
            ChangeEmailScreen {
                changingEmail = false
                runner.confirm(String(localized: "Email changed"))
            }
        }
        .navigationDestination(item: $step) { step in
            EmailCodeView(step: step, purpose: .confirmAddress, title: String(localized: "Confirm email"), button: String(localized: "Confirm email"),
                          again: { try await model.askToConfirmEmail() },
                          send: { challenge, code, _ in
                              try await model.confirmEmail(challenge: challenge, code: code)
                              self.step = nil
                              runner.confirm(String(localized: "Email confirmed"))
                          })
        }
    }

    private func confirm(_ email: String) async {
        await runner.run("confirm-email") {
            do {
                step = CodeStep(email: email, challenge: try await model.askToConfirmEmail())
            } catch let error as APIError where error.code == "EMAIL_CONFIRMED" {
                // Done on another device meanwhile.
                await model.reloadSession()
            }
        }
    }
}

/// Face ID before Relay opens. A choice for this device, and only after it has worked once.
private struct AppLockSection: View {
    @ObservedObject var lock: AppLock
    let account: String
    @State private var problem: String?

    var body: some View {
        let kind = lock.kind
        FormSection {
            if kind != .none || lock.isOn {
                Toggle(isOn: Binding(get: { lock.isOn }, set: { change(to: $0) })) {
                    Text(kind == .passcode || kind == .none ? String(localized: "Ask for the passcode") : String(localized: "Ask for \(kind.name)"))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .disabled(lock.isAsking)
                .accessibilityIdentifier("app-lock")
            } else {
                Text("Set a passcode on this device to lock Relay with it.").foregroundStyle(Color.quiet)
            }
        } footer: {
            if let problem {
                FieldProblem(text: problem, identifier: "app-lock-problem")
            } else if kind == .passcode {
                Text("When you open Relay, and when you come back after a minute.")
            } else if kind != .none {
                Text("When you open Relay, and when you come back after a minute. The device’s passcode works too.")
            }
        }
    }

    private func change(to on: Bool) {
        problem = nil
        guard on else { return lock.turnOff() }
        Task {
            let result = await lock.turnOn(for: account, reason: String(localized: "Lock Relay on this device"))
            guard result != .confirmed else { return }
            let words = result == .unavailable
                ? String(localized: "Set a passcode on this device first.")
                : String(localized: "That didn’t work, so it stays off.")
            problem = words
            announce(words)
        }
    }
}

/// Another address. The code goes to the new one, and nothing changes until it comes back.
struct ChangeEmailScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    /// Goes back past the code to My account.
    let changed: () -> Void
    @State private var email = ""
    @State private var password = ""
    @State private var problem: String?
    @State private var passwordProblem: String?
    @State private var step: Step?
    @FocusState private var typing: Bool

    /// The code of a proof, and then the one that went to the new address.
    private enum Step: Hashable {
        case proof(CodeStep)
        case newAddress(CodeStep, byPassword: Bool)
    }

    var body: some View {
        Form {
            FormSection {
                EmailField(title: String(localized: "New email"), text: $email, identifier: "new-email")
                    .focused($typing)
            } footer: {
                if let problem {
                    FieldProblem(text: problem, identifier: "new-email-problem")
                } else {
                    Text("We send a code there. Your email changes once you enter it.")
                }
            }
            ProofSection(password: $password, problem: passwordProblem, identifier: "new-email-password", codePending: runner.busy,
                         askForCode: { Task { await prove() } })
            if model.hasPassword {
                FormSection {
                    ActionButton(title: String(localized: "Send code"), pending: runner.isPending("email")) { Task { await send() } }
                        .formButton()
                        .accessibilityIdentifier("new-email-send")
                }
            }
        }
        .navigationTitle("Change email")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .onChange(of: email) { _, _ in problem = nil }
        .onChange(of: password) { _, now in if !now.isEmpty { passwordProblem = nil } }
        .navigationDestination(item: $step) { step in
            switch step {
            case let .proof(first):
                EmailCodeView(step: first, purpose: .proof, again: { try await model.askForProofCode() },
                              send: { challenge, code, _ in
                                  let address = email
                                  do {
                                      let next = try await model.askToChangeEmail(to: address, proof: .code(challengeId: challenge, code: code))
                                      self.step = .newAddress(CodeStep(email: address, challenge: next), byPassword: false)
                                  } catch let error as APIError where error.code == "SAME_EMAIL" || error.code == "INVALID_EMAIL" {
                                      self.step = nil
                                      refuse(error.message)
                                      throw CancellationError()
                                  }
                              })
                    .id(first.id)
            case let .newAddress(second, byPassword):
                EmailCodeView(step: second, purpose: .changeAddress, title: String(localized: "Confirm email"), button: String(localized: "Change email"),
                              otherEmail: { self.step = nil },
                              // The proof code was used up; asking again starts over.
                              again: byPassword ? { try await model.askToChangeEmail(to: second.email, proof: .password(password)) } : nil,
                              send: { challenge, code, _ in
                                  try await model.confirmEmail(challenge: challenge, code: code)
                                  changed()
                              })
                    .id(second.id)
            }
        }
    }

    private func hasEmail() -> Bool {
        guard !Typed.isEmail(email) else { return true }
        refuse(Typed.emailProblem(email))
        return false
    }

    private func refuse(_ words: String) {
        problem = words
        typing = true
        announce(words)
    }

    private func prove() async {
        guard hasEmail(), let own = model.session?.user.email else { return }
        await runner.run("proof") { step = .proof(CodeStep(email: own, challenge: try await model.askForProofCode())) }
    }

    private func send() async {
        guard hasEmail() else { return }
        guard !password.isEmpty else {
            passwordProblem = String(localized: "Enter your password.")
            return announce(String(localized: "Enter your password."))
        }
        let address = email
        await runner.run("email") {
            do {
                let challenge = try await model.askToChangeEmail(to: address, proof: .password(password))
                step = .newAddress(CodeStep(email: address, challenge: challenge), byPassword: true)
            } catch let error as APIError where error.code == "WRONG_PASSWORD" {
                password = ""
                passwordProblem = error.message
                announce(error.message)
                throw CancellationError()
            } catch let error as APIError where error.code == "SAME_EMAIL" || error.code == "INVALID_EMAIL" {
                refuse(error.message)
                throw CancellationError()
            }
        }
    }
}

/// The first password of an account that signs in with emailed codes. A code shows that it is them.
struct CreatePasswordScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var step: CodeStep?
    @State private var code: IdentifiedText?

    var body: some View {
        Form {
            FormSection {
                ActionButton(title: String(localized: "Send code"), pending: runner.isPending("proof")) { Task { await ask() } }
                    .formButton()
                    .accessibilityIdentifier("create-password-send")
            } header: {
                Text("With a password you don’t have to wait for an emailed code.").formIntroduction()
            } footer: {
                Text("We send a 6-digit code to your email first.")
            }
        }
        .navigationTitle("Create a password")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .navigationDestination(item: $step) { step in
            EmailCodeView(step: step, purpose: .proof, title: String(localized: "Create a password"), minimumPassword: model.minimumPasswordLength,
                          button: String(localized: "Save password"),
                          again: { try await model.askForProofCode() },
                          send: { challenge, code, password in
                              let recovery = try await model.createPassword(password, proof: .code(challengeId: challenge, code: code))
                              self.step = nil
                              if let recovery { await afterTheSlide { self.code = IdentifiedText(text: recovery) } } else { await model.reloadSession() }
                              runner.confirm(String(localized: "Password saved"))
                          })
        }
        .sheet(item: $code, onDismiss: { Task { await model.reloadSession() } }) { code in
            OneTimeCodeView(title: String(localized: "Recovery code"),
                            explanation: String(localized: "It gets you back in if you forget your password. Write it down and keep it somewhere safe. An earlier one no longer works."),
                            code: code.text, done: String(localized: "I saved it")) { model.confirmRecoveryCode(code.text) }
        }
    }

    private func ask() async {
        guard let email = model.session?.user.email else { return }
        await runner.run("proof") { step = CodeStep(email: email, challenge: try await model.askForProofCode()) }
    }
}

/// Every device where this person is signed in. This one first.
struct SignInsScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var loader = Loader<SignInList>("/auth/sessions")
    @StateObject private var runner = ActionRunner()
    @State private var ending: SignInList.SignIn?
    @State private var endingOthers = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { list in
            List {
                FormSection {
                    ForEach(list.ordered) { one in row(one) }
                } footer: {
                    if list.others == 0 { Text("You aren’t signed in anywhere else.").accessibilityIdentifier("no-other-sign-ins") }
                }
                if list.others > 0 {
                    FormSection {
                        Button(role: .destructive) { endingOthers = true } label: { Text("Sign out of other devices").tapRow() }
                            .disabled(runner.busy)
                            .accessibilityIdentifier("end-other-sign-ins")
                    }
                }
            }
            .glides(list.ordered.map(\.id))
            .refreshable { await load() }
        }
        .navigationTitle("Where you’re signed in")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .task { await load() }
        .confirmationDialog(endingOthersTitle, isPresented: $endingOthers, titleVisibility: .visible) {
            Button("Sign out of other devices", role: .destructive) { Task { await endOthers() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You stay signed in here. Kitchen devices stay paired.")
        }
        .confirmationDialog(ending.map { String(localized: "Sign out of \($0.name)?") } ?? "", isPresented: Binding(get: { ending != nil }, set: { if !$0 { ending = nil } }),
                            titleVisibility: .visible, presenting: ending) { one in
            Button("Sign out", role: .destructive) { Task { await end(one) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var endingOthersTitle: String {
        let count = loader.value?.others ?? 0
        return count == 1 ? String(localized: "Sign out of 1 other device?") : String(localized: "Sign out of \(count) other devices?")
    }

    private func row(_ one: SignInList.SignIn) -> some View {
        NameAndMore {
            VStack(alignment: .leading, spacing: 2) {
                Text(one.name)
                Text(one.current ? String(localized: "This device") : String(localized: "Last used \(Format.dateTime(one.lastActiveAt))"))
                    .font(.footnote)
                    .foregroundStyle(Color.quiet)
                if one.trusted {
                    Text("Stays signed in until \(Format.dateTime(one.expiresAt))").font(.footnote).foregroundStyle(Color.quiet)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(one.current ? "sign-in-current" : "sign-in-other")
        } more: {
            if !one.current {
                Button { ending = one } label: {
                    Text("Sign out").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                    .buttonStyle(.borderless)
                    .disabled(runner.busy)
                    .accessibilityLabel(Text("Sign out of \(one.name)"))
                    .accessibilityIdentifier("end-sign-in")
            }
        }
    }

    private func load() async { await loader.load { try await model.signIns() } }

    private func end(_ one: SignInList.SignIn) async {
        await runner.run("end", success: String(localized: "Signed out there")) {
            do {
                try await model.endSignIn(one.id)
            } catch let error as APIError where error.code == "NOT_FOUND" {
                // It ended by itself meanwhile, which is what was asked for.
            }
            await load()
        }
    }

    private func endOthers() async {
        await runner.run("end", success: String(localized: "Signed out on your other devices")) {
            _ = try await model.endOtherSignIns()
            await load()
        }
    }
}

/// Anyone can change their own PIN.
struct ChangePinScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var pin = ""
    @State private var again = ""
    @State private var saved = false
    @State private var problem: String?
    @FocusState private var focus: Field?

    private enum Field { case pin, again }

    var body: some View {
        Form {
            FormSection {
                VStack(alignment: .leading, spacing: 6) {
                    Text("New PIN (4 to 8 digits)").font(.subheadline).accessibilityHidden(true)
                    SecureField("", text: $pin)
                        .accessibilityLabel(Text("New PIN (4 to 8 digits)"))
                        .keyboardType(.numberPad)
                        .focused($focus, equals: .pin)
                        .accessibilityIdentifier("pin-field")
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("New PIN again").font(.subheadline).accessibilityHidden(true)
                    SecureField("", text: $again)
                        .accessibilityLabel(Text("New PIN again"))
                        .keyboardType(.numberPad)
                        .focused($focus, equals: .again)
                        .accessibilityIdentifier("pin-again")
                }
            } footer: {
                if let words = problem ?? Typed.pinProblem(pin) ?? mismatch {
                    FieldProblem(text: words, identifier: "pin-problem")
                } else {
                    Text("Your PIN unlocks shared kitchen devices as you. Don’t share it.")
                }
            }
            FormSection {
                ActionButton(title: String(localized: "Save PIN"), pending: runner.isPending("pin")) { save() }
                    .formButton()
                    .accessibilityIdentifier("pin-save")
            } footer: {
                if saved { SaveNote(text: String(localized: "PIN saved"), identifier: "pin-saved") }
            }
        }
        // Typing again means a new, unsaved PIN: the earlier confirmation no longer describes the form.
        .onChange(of: pin) { _, now in
            problem = nil
            if !now.isEmpty { saved = false }
        }
        .onChange(of: again) { _, now in if !now.isEmpty { problem = nil } }
        .navigationTitle("My PIN")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }

    /// Said once the second one is as long as the first: before that it is only not finished.
    private var mismatch: String? {
        Typed.isPin(pin) && again.count >= pin.count && pin != again ? String(localized: "The two PINs don’t match.") : nil
    }

    /// The button always answers: with the saved PIN, or with what is missing.
    private func save() {
        guard !runner.busy else { return }
        if let words = Typed.pinProblem(pin) { return refuse(words, .pin) }
        if !Typed.isPin(pin) { return refuse(String(localized: "Enter a PIN of 4 to 8 digits."), .pin) }
        if again.isEmpty { return refuse(String(localized: "Enter the same PIN again."), .again) }
        if pin != again { return refuse(String(localized: "The two PINs don’t match."), .again) }
        Task {
            let ok = await runner.run("pin") {
                do {
                    try await model.command("access.setPin", ["pin": .string(pin)])
                } catch let error as APIError where error.code == "INVALID_PIN" {
                    let words = error.worded(for: .account).message
                    again = ""
                    refuse(words, .pin)
                    throw CancellationError()
                }
            }
            if ok {
                focus = nil
                pin = ""
                again = ""
                saved = true
                announce(String(localized: "PIN saved"))
            }
        }
    }

    private func refuse(_ words: String, _ field: Field) {
        problem = words
        focus = field
        announce(words)
    }
}

/// The owner's way back in without the password. Making a code takes the password, or a code by email:
/// a phone left open is not enough.
struct RecoveryCodeScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var password = ""
    @State private var code: IdentifiedText?
    @State private var problem: String?
    @State private var step: CodeStep?
    @FocusState private var typing: Bool

    /// The last try to make one got no answer.
    @State private var unsure = false

    private var made: Date? { model.savedRecoveryCode }

    var body: some View {
        Form {
            FormSection {
                if let made {
                    ValueRow(label: String(localized: "Made"), value: Format.dateTime(made, timeZone: model.workspace?.timeZone))
                        .accessibilityIdentifier("recovery-code-made")
                } else {
                    Text("You don’t have a saved recovery code.").accessibilityIdentifier("recovery-code-made")
                }
            } footer: {
                Text(made == nil
                    ? "If you forget your password, this code and your email get you back in. Keep it somewhere safe, away from this device."
                    : "If you forget your password, this code and your email get you back in. If you lost it, make a new one: the old one stops working.")
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("recovery-code-hint")
            }
            if unsure {
                FormSection {
                    Banner(text: String(localized: "Relay didn’t answer, so the code you had may no longer work. Make a new one once you’re connected."), tone: .warning)
                        .formButton()
                        .accessibilityIdentifier("recovery-code-unsure")
                }
            }
            ProofSection(password: $password, problem: problem, identifier: "recovery-code-password", codePending: runner.busy,
                         askForCode: { Task { await askForCode() } })
                .focused($typing)
            if model.hasPassword {
                FormSection {
                    ActionButton(title: made == nil ? String(localized: "Make a recovery code") : String(localized: "Make a new code"),
                                 pending: runner.isPending("recovery-code")) { Task { await makeByPassword() } }
                        .formButton()
                        .accessibilityIdentifier("recovery-code-make")
                }
            }
        }
        .onChange(of: password) { _, now in if !now.isEmpty { problem = nil } }
        .navigationTitle("Recovery code")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .navigationDestination(item: $step) { step in
            EmailCodeView(step: step, purpose: .proof, button: String(localized: "Make a new code"),
                          again: { try await model.askForProofCode() },
                          send: { challenge, code, _ in
                              let made = try await make(.code(challengeId: challenge, code: code))
                              self.step = nil
                              await afterTheSlide { self.code = made }
                          })
        }
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Recovery code"),
                            explanation: String(localized: "Write it down and keep it somewhere safe. It works once, together with your email."),
                            code: code.text, done: String(localized: "I saved it")) { model.confirmRecoveryCode(code.text) }
        }
    }

    private func make(_ proof: Proof) async throws -> IdentifiedText {
        do {
            let made = IdentifiedText(text: try await model.createRecoveryCode(proof))
            unsure = false
            return made
        } catch let error as APIError {
            if error.isUnreachable { unsure = true }
            throw error
        }
    }

    private func makeByPassword() async {
        guard !password.isEmpty else { return refuse(String(localized: "Enter your password.")) }
        let ok = await runner.run("recovery-code") {
            do {
                code = try await make(.password(password))
            } catch let error as APIError where error.code == "WRONG_PASSWORD" {
                password = ""
                refuse(error.message)
                throw CancellationError()
            }
        }
        if ok {
            password = ""
            typing = false
        }
    }

    /// Said under the field, with the cursor still in it: only the password is typed again.
    private func refuse(_ words: String) {
        problem = words
        typing = true
        announce(words)
    }

    private func askForCode() async {
        guard let email = model.session?.user.email else { return }
        await runner.run("proof") { step = CodeStep(email: email, challenge: try await model.askForProofCode()) }
    }
}

/// Changing one's own password. The current one is asked for, so a phone left open is not enough.
struct ChangePasswordScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var current = ""
    @State private var new = ""
    @State private var saved = false
    @State private var code: IdentifiedText?
    @State private var problem: Problem?
    @FocusState private var focus: Field?

    private enum Field { case current, new }
    private struct Problem: Equatable {
        let field: Field
        let words: String
    }

    var body: some View {
        Form {
            FormSection {
                // Shown, and there for a password manager: it saves the new password under this name.
                if let email = model.session?.user.email {
                    TextField("Email", text: .constant(email))
                        .credentialType(.username)
                        .foregroundStyle(Color.quiet)
                        .disabled(true)
                }
                SecureField("Current password", text: $current)
                    .credentialType(.password)
                    .focused($focus, equals: .current)
                    .accessibilityIdentifier("password-current")
                SecureField("New password", text: $new)
                    .credentialType(.newPassword)
                    .focused($focus, equals: .new)
                    .accessibilityHint(Text("At least \(model.minimumPasswordLength) characters. You are signed out on your other devices."))
                    .accessibilityIdentifier("password-new")
            } footer: {
                if let problem {
                    FieldProblem(text: problem.words, identifier: "password-problem")
                } else {
                    Text("At least \(model.minimumPasswordLength) characters. You are signed out on your other devices.")
                }
            }
            FormSection {
                ActionButton(title: String(localized: "Change password"), pending: runner.isPending("password")) { save() }
                    .formButton()
                    .accessibilityIdentifier("password-save")
            } footer: {
                if saved { SaveNote(text: String(localized: "Password changed"), identifier: "password-changed") }
            }
        }
        // Typing again means another, unsaved change: the earlier confirmation no longer describes the form.
        .onChange(of: new) { _, now in
            if problem?.field == .new { problem = nil }
            if !now.isEmpty { saved = false }
        }
        .onChange(of: current) { _, now in if !now.isEmpty, problem?.field == .current { problem = nil } }
        .navigationTitle("Change password")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Recovery code"),
                            explanation: String(localized: "Your password changed, so your old recovery code no longer works. Write this one down and keep it somewhere safe."),
                            code: code.text, done: String(localized: "I saved it")) { model.confirmRecoveryCode(code.text) }
        }
    }

    private func save() {
        guard !runner.busy else { return }
        if current.isEmpty { return refuse(String(localized: "Enter your current password."), .current) }
        if new.count < model.minimumPasswordLength {
            return refuse(String(localized: "Use at least \(model.minimumPasswordLength) characters for the new password."), .new)
        }
        problem = nil
        Task {
            let ok = await runner.run("password") {
                do {
                    code = try await model.changePassword(current: current, new: new).map(IdentifiedText.init(text:))
                } catch let error as APIError where error.code == "WRONG_PASSWORD" {
                    // The new one was fine and stays; only the wrong one is typed again.
                    current = ""
                    refuse(error.message, .current)
                    throw CancellationError()
                } catch let error as APIError where error.code == "SAME_PASSWORD" || error.code == "WEAK_PASSWORD" {
                    refuse(error.message, .new)
                    throw CancellationError()
                }
            }
            if ok {
                focus = nil
                current = ""
                new = ""
                saved = true
                announce(String(localized: "Password changed"))
            }
        }
    }

    private func refuse(_ words: String, _ field: Field) {
        problem = Problem(field: field, words: words)
        focus = field
        announce(words)
    }
}

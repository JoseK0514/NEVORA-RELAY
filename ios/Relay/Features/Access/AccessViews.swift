import SwiftUI

/// First screen on a device that is neither signed in nor paired.
struct WelcomeView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var email = ""
    @State private var password = ""
    @State private var path: [Route] = []

    enum Route: Hashable {
        case signUp, invitation, pair, passwordCode
    }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                if let notice = model.notice {
                    Section {
                        Banner(text: notice, tone: .warning)
                            .listRowInsets(EdgeInsets())
                            .accessibilityIdentifier("access-notice")
                    }
                }
                Section {
                    RelayMark(size: 72)
                        .frame(maxWidth: .infinity)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
                Section {
                    TextField("Email", text: $email)
                        .credentialType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("signin-email")
                    SecureField("Password", text: $password)
                        .credentialType(.password)
                        .accessibilityIdentifier("signin-password")
                } header: {
                    Text("Sign in")
                } footer: {
                    Text("For owners and managers. Kitchen staff unlock a paired device with a PIN.")
                }
                Section {
                    ActionButton(title: String(localized: "Sign in"), pending: runner.isPending("signin"),
                                 disabled: email.isEmpty || password.isEmpty) {
                        Task {
                            await runner.run("signin") {
                                try await model.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password)
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("signin-submit")
                }
                Section {
                    NavigationLink(value: Route.passwordCode) {
                        Label("Forgot your password? I have a code", systemImage: "key")
                    }
                    .accessibilityIdentifier("go-password-code")
                }
                Section("New here?") {
                    NavigationLink(value: Route.signUp) {
                        Label("Set up a restaurant", systemImage: "building.2")
                    }
                    .accessibilityIdentifier("go-signup")
                    NavigationLink(value: Route.invitation) {
                        Label("I have an invitation code", systemImage: "envelope.open")
                    }
                    .accessibilityIdentifier("go-invitation")
                    NavigationLink(value: Route.pair) {
                        Label("Pair this device with a kitchen", systemImage: "ipad.and.iphone")
                    }
                    .accessibilityIdentifier("go-pair")
                }
            }
            .navigationTitle("Relay")
            .toolbar {
                if let label = model.environmentLabel {
                    ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label) }
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .signUp: SignUpView()
                case .invitation: RedeemInvitationView()
                case .pair: PairDeviceView()
                case .passwordCode: ResetPasswordView()
                }
            }
            .actionFeedback(runner)
        }
    }
}

struct SignUpView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""

    private var minimumLength: Int { model.meta?.minimumPasswordLength ?? 10 }
    private var valid: Bool { !name.trimmingCharacters(in: .whitespaces).isEmpty && email.contains("@") && password.count >= minimumLength }

    var body: some View {
        Form {
            Section {
                TextField("Your name", text: $name)
                    .credentialType(.name)
                    .accessibilityIdentifier("signup-name")
                TextField("Email", text: $email)
                    .credentialType(.username)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("signup-email")
                SecureField("Password", text: $password)
                    .credentialType(.newPassword)
                    .accessibilityIdentifier("signup-password")
            } header: {
                Text("Owner account")
            } footer: {
                Text("Use at least \(minimumLength) characters. Next you’ll name the restaurant and its first location.")
            }
            Section {
                ActionButton(title: String(localized: "Create account"), pending: runner.isPending("signup"), disabled: !valid) {
                    Task {
                        await runner.run("signup") {
                            try await model.signUp(name: name.trimmingCharacters(in: .whitespaces), email: email.trimmingCharacters(in: .whitespaces), password: password)
                        }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("signup-submit")
            }
        }
        .navigationTitle("Set up a restaurant")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }
}

/// Accepting an invitation sets the person's own password and PIN. No message is sent: the code
/// is handed over by whoever created the invitation.
struct RedeemInvitationView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""
    @State private var password = ""
    @State private var pin = ""
    @State private var forgotOld = false
    @State private var accepted: RedeemResponse?
    @FocusState private var pinFocused: Bool

    private var minimumLength: Int { model.meta?.minimumPasswordLength ?? 10 }
    private var pinValid: Bool { pin.isEmpty || (pin.count >= 4 && pin.count <= 8 && pin.allSatisfy(\.isNumber)) }
    private var valid: Bool { !code.trimmingCharacters(in: .whitespaces).isEmpty && password.count >= minimumLength && pinValid }

    var body: some View {
        Form {
            if let accepted {
                Section {
                    Label("Invitation accepted", systemImage: "checkmark.circle.fill")
                        .foregroundStyle(Color.statusGood)
                        .accessibilityIdentifier("invitation-accepted")
                    Text("\(accepted.displayName), you’re set up as \(Format.role(accepted.role)). Your work happens on a kitchen device: open Relay there, choose your name and enter your PIN.")
                }
            } else {
                Section {
                    TextField("Invitation code", text: $code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.body.monospaced())
                        .accessibilityIdentifier("invite-code")
                } footer: {
                    Text("Ask the person who invited you for the code. It works once and expires.")
                }
                Section {
                    SecureField("Choose a password", text: $password)
                        .credentialType(.newPassword)
                        .accessibilityIdentifier("invite-password")
                    SecureField("Choose a PIN (4 to 8 digits)", text: $pin)
                        .keyboardType(.numberPad)
                        .focused($pinFocused)
                        .accessibilityIdentifier("invite-pin")
                } footer: {
                    Text("At least \(minimumLength) characters for the password. The PIN unlocks shared kitchen devices as you: kitchen and pass staff must choose one.")
                }
                Section {
                    Toggle("I worked here before and forgot my password", isOn: $forgotOld)
                        .accessibilityIdentifier("invite-new-password")
                } footer: {
                    Text(forgotOld
                        ? "The password you choose above replaces the old one. This works only if you no longer have access at any restaurant."
                        : "If this email already has a Relay account, enter the password you already use.")
                }
                Section {
                    ActionButton(title: String(localized: "Accept invitation"), pending: runner.isPending("redeem"), disabled: !valid) {
                        Task {
                            await runner.run("redeem") {
                                let response = try await model.redeemInvitation(code: code.trimmingCharacters(in: .whitespaces), password: password, pin: pin.isEmpty ? nil : pin, newPassword: forgotOld)
                                if response.token == nil { accepted = response }
                            }
                            // The role is only known to the server; when it says this role needs a PIN, go straight to it.
                            if runner.failure?.code == "PIN_REQUIRED" { pinFocused = true }
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("invite-submit")
                }
            }
        }
        .navigationTitle("Invitation")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }
}

/// The way back in for someone who forgot their password. The owner makes the code in Team and gives
/// it to them in person; nothing is sent.
struct ResetPasswordView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""
    @State private var password = ""

    private var minimumLength: Int { model.meta?.minimumPasswordLength ?? 10 }
    private var cleanCode: String { code.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        Form {
            Section {
                TextField("Password code", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
                    .accessibilityIdentifier("reset-code")
            } footer: {
                Text("The owner of the restaurant makes the code under Setup, then Team, and gives it to you in person. It works once, for one hour.")
            }
            Section {
                SecureField("New password", text: $password)
                    .credentialType(.newPassword)
                    .accessibilityIdentifier("reset-password")
            } footer: {
                Text("At least \(minimumLength) characters. You are signed out everywhere else you signed in with your password.")
            }
            Section {
                ActionButton(title: String(localized: "Save and sign in"), pending: runner.isPending("reset"),
                             disabled: cleanCode.count < 6 || password.count < minimumLength) {
                    Task {
                        await runner.run("reset") { try await model.resetPassword(code: cleanCode, password: password) }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("reset-submit")
            }
        }
        .navigationTitle("New password")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }
}

/// Pairing ties this device to one location with a purpose (a station, the pass, or management).
struct PairDeviceView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var code = ""

    var body: some View {
        Form {
            Section {
                TextField("Pairing code", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
                    .accessibilityIdentifier("pair-code")
            } footer: {
                Text("A manager creates a pairing code under Devices. It works once and expires after a few minutes.")
            }
            Section {
                ActionButton(title: String(localized: "Pair this device"), pending: runner.isPending("pair"),
                             disabled: code.trimmingCharacters(in: .whitespaces).isEmpty) {
                    Task {
                        await runner.run("pair") { try await model.pairDevice(code: code.trimmingCharacters(in: .whitespaces)) }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("pair-submit")
            }
        }
        .navigationTitle("Pair device")
        .navigationBarTitleDisplayMode(.inline)
        .actionFeedback(runner)
    }
}

/// A paired device at rest: staff choose their name and enter their own PIN.
struct DeviceUnlockView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var selected: DeviceContext.Staff?
    @State private var pin = ""
    @State private var removingPairing = false
    @FocusState private var pinFocused: Bool

    var body: some View {
        NavigationStack {
            List {
                if let notice = model.notice {
                    Section {
                        Banner(text: notice, tone: .warning)
                            .listRowInsets(EdgeInsets())
                            .accessibilityIdentifier("access-notice")
                    }
                }
                if let context = model.deviceContext {
                    Section {
                        ValueRow(label: String(localized: "Restaurant"), value: context.businessName)
                        ValueRow(label: String(localized: "Location"), value: context.locationName)
                        ValueRow(label: String(localized: "This device"), value: deviceSummary(context))
                    }
                    if let selected {
                        Section {
                            SecureField("PIN", text: $pin)
                                .keyboardType(.numberPad)
                                .focused($pinFocused)
                                .font(.title2.monospaced())
                                .submitLabel(.go)
                                .onSubmit { if pin.count >= 4 { Task { await unlock(selected) } } }
                                .accessibilityIdentifier("unlock-pin")
                            Button("Choose someone else") {
                                self.selected = nil
                                pin = ""
                            }
                            .frame(minHeight: 44)
                        } header: {
                            Text("Enter PIN for \(selected.displayName)")
                        }
                    } else if context.staff.isEmpty {
                        Section {
                            Text("No one can unlock this device yet. A manager needs to invite staff and give them access to this station.")
                                .foregroundStyle(.secondary)
                        }
                    } else {
                        Section("Who’s working?") {
                            ForEach(context.staff) { person in
                                Button {
                                    selected = person
                                    pin = ""
                                    pinFocused = true
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(person.displayName).font(.headline).foregroundStyle(.primary)
                                            Text(Format.role(person.role)).font(.subheadline).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right").foregroundStyle(.tertiary).accessibilityHidden(true)
                                    }
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .accessibilityIdentifier("staff-\(person.displayName)")
                            }
                        }
                    }
                } else {
                    LoadingState()
                }
                Section {
                    Button("Remove pairing from this device…", role: .destructive) { removingPairing = true }
                        .frame(minHeight: 44)
                        .disabled(model.deviceContext == nil)
                        .accessibilityIdentifier("forget-device")
                } footer: {
                    Text("Needs the PIN of an owner or manager. Removing the pairing signs this device out of the restaurant until it is paired again.")
                }
            }
            .safeAreaInset(edge: .bottom) {
                // The number pad has no return key. The one Unlock button stays above the keyboard,
                // or at the bottom of the screen without one, so it is never covered. It is part of
                // the screen on purpose: a button placed on the keyboard itself did not respond.
                if let selected {
                    ActionButton(title: String(localized: "Unlock"), symbol: "lock.open.fill", pending: runner.isPending("unlock"), disabled: pin.count < 4) {
                        Task { await unlock(selected) }
                    }
                    .accessibilityIdentifier("unlock-submit")
                    .frame(maxWidth: 520)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .background(.bar)
                }
            }
            .navigationTitle("Locked")
            .toolbar {
                if let label = model.environmentLabel {
                    ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label) }
                }
            }
            .sheet(isPresented: $removingPairing) {
                RemovePairingSheet(people: model.deviceContext?.canUnpair ?? [])
            }
            .actionFeedback(runner)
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

    private func unlock(_ person: DeviceContext.Staff) async {
        let ok = await runner.run("unlock") {
            try await model.unlock(membershipId: person.membershipId, pin: pin)
        }
        if !ok { pin = "" }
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
    @State private var pin = ""

    var body: some View {
        FormSheet(title: String(localized: "Remove pairing"), confirmTitle: String(localized: "Remove"),
                  confirmDisabled: membershipId.isEmpty || pin.count < 4, runner: runner, confirm: submit) {
            if people.isEmpty {
                Section {
                    Text("No owner or manager has a PIN yet, so the pairing can’t be removed here. An owner or manager can remove this device from their own phone, under Setup, then Devices.")
                        .accessibilityIdentifier("unpair-unavailable")
                }
            } else {
                Section("Who is removing it?") {
                    ForEach(people) { person in
                        let chosen = person.membershipId == membershipId
                        Button {
                            membershipId = person.membershipId
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(person.displayName).font(.headline).foregroundStyle(.primary)
                                    Text(Format.role(person.role)).font(.subheadline).foregroundStyle(.secondary)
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
                Section {
                    SecureField("PIN", text: $pin)
                        .keyboardType(.numberPad)
                        .font(.title2.monospaced())
                        .accessibilityIdentifier("unpair-pin")
                } footer: {
                    Text("This device stops showing tickets straight away. Anyone using it is signed out, and it must be paired again with a new code.")
                }
            }
        }
        .onAppear { if membershipId.isEmpty, people.count == 1, let only = people.first { membershipId = only.membershipId } }
    }

    private func submit() async -> Bool {
        let ok = await runner.run("unpair") { try await model.removePairing(membershipId: membershipId, pin: pin) }
        if !ok { pin = "" }
        return ok
    }
}

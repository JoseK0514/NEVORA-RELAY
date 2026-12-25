import SwiftUI

enum ManagerTab: Hashable {
    case today, kitchen, inventory, setup
}

/// Owner and manager navigation: four tabs along the bottom on iPhone and iPad. Today is what
/// happened, Kitchen is what is happening, Inventory is what is on the shelf, and Setup is
/// everything that is arranged once and then left alone.
///
/// On iPad the system would float the tabs in the title bar, where they crowd a screen's own
/// buttons in portrait. The tab view is therefore told it is compact, which keeps the bar at the
/// bottom, and each screen is handed the real size class back so its own layout still uses the
/// iPad's width.
struct ManagerShell: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.horizontalSizeClass) private var sizeClass
    let workspace: Workspace
    @State private var tab: ManagerTab = .today

    var body: some View {
        TabView(selection: $tab) {
            if workspace.canAny(["orders.view", "kitchen.view"]) {
                Tab("Today", systemImage: "sun.max", value: ManagerTab.today) {
                    NavigationStack { TodayScreen(workspace: workspace, tab: $tab) }.environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.canAny(["kitchen.view", "expedite.view", "kitchen.work"]) {
                Tab("Kitchen", systemImage: "flame", value: ManagerTab.kitchen) {
                    NavigationStack {
                        BoardScreen(workspace: workspace, mode: .expediter)
                            .navigationTitle("Kitchen")
                            .managerToolbar()
                            .modifier(SampleOrderToolbar(isDemo: workspace.isDemo && workspace.canAny(["config.manage", "pos.manage"])))
                    }
                    .environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.can("inventory.view") {
                Tab("Inventory", systemImage: "shippingbox", value: ManagerTab.inventory) {
                    NavigationStack { InventoryScreen(workspace: workspace) }.environment(\.horizontalSizeClass, sizeClass)
                }
            }
            Tab("Setup", systemImage: "gearshape", value: ManagerTab.setup) {
                NavigationStack { SetupTabScreen(workspace: workspace) }.environment(\.horizontalSizeClass, sizeClass)
            }
        }
        .tabViewStyle(.tabBarOnly)
        .environment(\.horizontalSizeClass, .compact)
    }
}

extension View {
    /// Every management screen shows which environment it is looking at.
    func managerToolbar() -> some View {
        modifier(ManagerToolbar())
    }
}

private struct ManagerToolbar: ViewModifier {
    @EnvironmentObject private var model: AppModel
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        content.toolbar {
            if let label = model.environmentLabel {
                // An iPhone title bar also holds a screen's own buttons, so it gets the short form.
                // The full label is on the sign-in screen and at the top of Setup.
                ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label, compact: sizeClass == .compact) }
            }
        }
    }
}

/// What is arranged once and then left alone: the menu and its stations, the people and their
/// devices, the POS, the restaurant's own settings, and the records kept of everything.
struct SetupTabScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var demoRunner = ActionRunner()
    let workspace: Workspace
    @State private var confirmSignOut = false

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(workspace.businessName).font(.headline)
                    Text("\(workspace.location.name) · \(workspace.userName) · \(Format.role(workspace.role))")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    if let label = model.environmentLabel {
                        Text(label).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                if let session = model.session, session.businesses.flatMap(\.locations).count > 1 {
                    NavigationLink {
                        LocationPicker()
                    } label: {
                        Label("Switch location", systemImage: "arrow.left.arrow.right")
                    }
                    .accessibilityIdentifier("switch-location")
                }
                // From the owner's own sign-in only, and never in the demo, which has one location.
                if workspace.role == "owner", !workspace.isDemo, !workspace.isSharedDevice {
                    NavigationLink {
                        AddLocationScreen(workspace: workspace)
                    } label: {
                        Label("Add location", systemImage: "plus.circle")
                    }
                    .accessibilityIdentifier("add-location")
                }
                if !workspace.isDemo, workspace.canAny(["config.manage", "business.manage"]) {
                    NavigationLink {
                        SetupScreen(workspace: workspace)
                    } label: {
                        Label("Setup checklist", systemImage: "checklist")
                    }
                    .accessibilityIdentifier("more-setup")
                }
            }
            if workspace.isDemo, !workspace.isSharedDevice, workspace.can("business.manage") {
                DemoSection(runner: demoRunner, full: true)
            }
            // A section is shown only when this person can open something in it.
            if workspace.canAny(["recipes.manage", "config.manage", "pos.manage"]) {
                Section("Menu and stations") {
                    NavigationLink {
                        MenuRoutingScreen(workspace: workspace)
                    } label: {
                        Label("Menu and routing", systemImage: "arrow.triangle.branch")
                    }
                    .accessibilityIdentifier("more-menu")
                    NavigationLink {
                        CategoryRoutingScreen(workspace: workspace)
                    } label: {
                        Label("Routing by category", systemImage: "rectangle.3.group")
                    }
                    .accessibilityIdentifier("more-categories")
                    NavigationLink {
                        StationsScreen(workspace: workspace)
                    } label: {
                        Label("Stations", systemImage: "square.grid.2x2")
                    }
                    .accessibilityIdentifier("more-stations")
                    // Recipes live with the stock they use. They stay here for someone who can
                    // edit recipes but is not shown the Inventory tab.
                    if !workspace.can("inventory.view") {
                        NavigationLink {
                            RecipesScreen(workspace: workspace)
                        } label: {
                            Label("Recipes", systemImage: "book")
                        }
                        .accessibilityIdentifier("more-recipes")
                    }
                }
            }
            Section("Team and devices") {
                if workspace.canAny(["team.manage", "team.kitchen"]) {
                    NavigationLink {
                        TeamScreen(workspace: workspace)
                    } label: {
                        Label("Team", systemImage: "person.2")
                    }
                    .accessibilityIdentifier("more-team")
                }
                if workspace.can("devices.manage") {
                    NavigationLink {
                        DevicesScreen(workspace: workspace)
                    } label: {
                        Label("Devices", systemImage: "ipad.and.iphone")
                    }
                    .accessibilityIdentifier("more-devices")
                }
                NavigationLink {
                    ChangePinScreen()
                } label: {
                    Label("My PIN", systemImage: "number")
                }
                .accessibilityIdentifier("my-pin")
                // A shared device is opened with a PIN, and a password is never typed on one.
                if !workspace.isSharedDevice {
                    NavigationLink {
                        ChangePasswordScreen()
                    } label: {
                        Label("My password", systemImage: "key")
                    }
                    .accessibilityIdentifier("my-password")
                    // A manager who forgets the password gets a code from the owner.
                    if workspace.role == "owner" {
                        NavigationLink {
                            RecoveryCodeScreen()
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Recovery code")
                                    if model.session?.user.savedRecoveryCode == nil {
                                        Text("Not saved yet. You need it if you forget your password.")
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            } icon: {
                                Image(systemName: "lifepreserver")
                            }
                        }
                        .accessibilityIdentifier("my-recovery-code")
                    }
                }
            }
            if workspace.canAny(["pos.manage", "diagnostics.view", "config.manage", "business.manage"]) {
                Section("POS and restaurant") {
                    if !workspace.isDemo, workspace.canAny(["pos.manage", "diagnostics.view"]) {
                        NavigationLink {
                            IntegrationScreen(workspace: workspace)
                        } label: {
                            Label("POS connection", systemImage: "point.3.connected.trianglepath.dotted")
                        }
                        .accessibilityIdentifier("more-integration")
                    }
                    if workspace.canAny(["config.manage", "business.manage"]) {
                        NavigationLink {
                            LocationSettingsScreen(workspace: workspace)
                        } label: {
                            Label("Restaurant settings", systemImage: "building.2")
                        }
                        .accessibilityIdentifier("more-settings")
                    }
                }
            }
            if workspace.canAny(["orders.view", "exceptions.manage", "expedite.view", "diagnostics.view", "audit.view", "export.run", "business.manage"]) {
                Section("Records") {
                    if workspace.can("orders.view") {
                        NavigationLink {
                            DailyReviewScreen(workspace: workspace)
                        } label: {
                            Label("Daily review", systemImage: "calendar")
                        }
                        .accessibilityIdentifier("more-daily")
                    }
                    if workspace.canAny(["exceptions.manage", "expedite.view", "diagnostics.view"]) {
                        NavigationLink {
                            ExceptionsScreen(workspace: workspace)
                        } label: {
                            Label("Exceptions", systemImage: "exclamationmark.bubble")
                        }
                        .accessibilityIdentifier("more-exceptions")
                    }
                    if workspace.can("audit.view") {
                        NavigationLink {
                            AuditScreen(workspace: workspace)
                        } label: {
                            Label("Audit log", systemImage: "doc.text.magnifyingglass")
                        }
                        .accessibilityIdentifier("more-audit")
                    }
                    if workspace.can("export.run") {
                        NavigationLink {
                            ExportScreen(workspace: workspace)
                        } label: {
                            Label("Export", systemImage: "square.and.arrow.up")
                        }
                        .accessibilityIdentifier("more-export")
                    }
                    if workspace.canAny(["exceptions.manage", "business.manage", "diagnostics.view"]) {
                        NavigationLink {
                            RecoveryScreen(workspace: workspace)
                        } label: {
                            Label("Recovery", systemImage: "cross.case")
                        }
                        .accessibilityIdentifier("more-recovery")
                    }
                }
            }
            if !workspace.isDemo, !workspace.isSharedDevice, workspace.canAny(["business.manage", "config.manage"]) {
                OpenDemoSection(runner: demoRunner)
            }
            #if DEBUG
            if !workspace.isDemo, workspace.can("pos.manage"), model.meta?.developmentControls == true {
                Section {
                    NavigationLink {
                        SimulatedPOSScreen(workspace: workspace)
                    } label: {
                        Label("Simulated POS", systemImage: "hammer")
                    }
                    .accessibilityIdentifier("more-simpos")
                } header: {
                    Text("Testing tools")
                } footer: {
                    Text("Sends synthetic tickets through the same intake path a real POS would use. Not part of release builds.")
                }
            }
            #endif
            Section {
                if workspace.isSharedDevice {
                    Button {
                        Task { await model.lock() }
                    } label: {
                        Label("Lock device", systemImage: "lock.fill")
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("lock-device")
                }
                Button(role: .destructive) {
                    confirmSignOut = true
                } label: {
                    Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .frame(minHeight: 44)
                .accessibilityIdentifier("sign-out")
            }
        }
        .navigationTitle("Setup")
        .managerToolbar()
        .actionFeedback(demoRunner)
        .confirmationDialog("Sign out of Relay on this device?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct LocationPicker: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            ForEach(model.session?.businesses ?? []) { business in
                Section(business.name) {
                    ForEach(business.locations) { location in
                        Button {
                            model.select(locationId: location.id)
                            dismiss()
                        } label: {
                            HStack {
                                Text(location.name).foregroundStyle(.primary)
                                Spacer()
                                if location.id == model.selectedLocationId {
                                    Image(systemName: "checkmark").accessibilityLabel(Text("Current location"))
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(location.id == model.selectedLocationId ? .isSelected : [])
                        .accessibilityIdentifier("location-\(location.name)")
                    }
                }
            }
        }
        .navigationTitle("Switch location")
        .managerToolbar()
    }
}

/// Anyone can change their own PIN.
struct ChangePinScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var pin = ""
    @State private var again = ""
    @State private var saved = false

    private var wellFormed: Bool { pin.count >= 4 && pin.count <= 8 && pin.allSatisfy(\.isNumber) }
    private var valid: Bool { wellFormed && pin == again }

    var body: some View {
        Form {
            Section {
                SecureField("New PIN (4 to 8 digits)", text: $pin)
                    .keyboardType(.numberPad)
                    .accessibilityIdentifier("pin-field")
                // Typed twice: a PIN is hidden as it is entered, and a slip would lock its owner out.
                SecureField("New PIN again", text: $again)
                    .keyboardType(.numberPad)
                    .accessibilityIdentifier("pin-again")
            } footer: {
                if wellFormed, !again.isEmpty, pin != again {
                    Text("The two PINs don’t match.").foregroundStyle(Color.statusCritical)
                } else {
                    Text("Your PIN unlocks shared kitchen devices as you. Don’t share it.")
                }
            }
            Section {
                ActionButton(title: String(localized: "Save PIN"), pending: runner.isPending("pin"), disabled: !valid) {
                    Task {
                        let ok = await runner.run("pin", success: String(localized: "PIN saved")) {
                            try await model.command("access.setPin", ["pin": .string(pin)])
                        }
                        if ok {
                            pin = ""
                            again = ""
                            saved = true
                        }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                if saved {
                    Label("PIN saved", systemImage: "checkmark.circle.fill").foregroundStyle(Color.statusGood).accessibilityIdentifier("pin-saved")
                }
            }
        }
        // Typing again means a new, unsaved PIN: the earlier confirmation no longer describes the form.
        .onChange(of: pin) { _, now in if !now.isEmpty { saved = false } }
        .navigationTitle("My PIN")
        .managerToolbar()
        .actionFeedback(runner)
    }
}

/// The owner's way back in without the password. Making a code takes the password: a phone left open
/// is not enough.
struct RecoveryCodeScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    @State private var password = ""
    @State private var code: IdentifiedText?

    /// The last try to make one got no answer.
    @State private var unsure = false

    private var made: Date? { model.session?.user.savedRecoveryCode }

    var body: some View {
        Form {
            Section {
                if let made {
                    LabeledContent("Made", value: Format.dateTime(made, timeZone: model.workspace?.timeZone))
                        .accessibilityIdentifier("recovery-code-made")
                } else {
                    Text("You don’t have a saved recovery code.").accessibilityIdentifier("recovery-code-made")
                }
            } footer: {
                Text(made == nil
                    ? "If you forget your password, this code and your email get you back in. Keep it somewhere safe, away from this device."
                    : "If you forget your password, this code and your email get you back in. If you lost it, make a new one: the old one stops working.")
            }
            if unsure {
                Section {
                    Banner(text: String(localized: "Relay didn’t answer, so the code you had may no longer work. Make a new one once you’re connected."), tone: .warning)
                        .listRowInsets(EdgeInsets())
                        .accessibilityIdentifier("recovery-code-unsure")
                }
            }
            Section {
                SecureField("Your password", text: $password)
                    .credentialType(.password)
                    .accessibilityIdentifier("recovery-code-password")
            }
            Section {
                ActionButton(title: made == nil ? String(localized: "Make a recovery code") : String(localized: "Make a new code"),
                             pending: runner.isPending("recovery-code"), disabled: password.isEmpty) {
                    Task {
                        await runner.run("recovery-code") {
                            do {
                                code = IdentifiedText(text: try await model.createRecoveryCode(password: password))
                                unsure = false
                            } catch let error as APIError {
                                if error.isUnreachable { unsure = true }
                                throw error
                            }
                        }
                        password = ""
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("recovery-code-make")
            }
        }
        .navigationTitle("Recovery code")
        .managerToolbar()
        .actionFeedback(runner)
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Recovery code"),
                            explanation: String(localized: "Write it down and keep it somewhere safe. It works once, together with your email."),
                            code: code.text, done: String(localized: "I saved it")) { model.confirmRecoveryCode(code.text) }
        }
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

    private var minimumLength: Int { model.meta?.minimumPasswordLength ?? 10 }
    private var valid: Bool { !current.isEmpty && new.count >= minimumLength }

    var body: some View {
        Form {
            Section {
                // Shown, and there for a password manager: it saves the new password under this name.
                if let email = model.session?.user.email {
                    TextField("Email", text: .constant(email))
                        .credentialType(.username)
                        .foregroundStyle(.secondary)
                        .disabled(true)
                }
                SecureField("Current password", text: $current)
                    .credentialType(.password)
                    .accessibilityIdentifier("password-current")
                SecureField("New password", text: $new)
                    .credentialType(.newPassword)
                    .accessibilityIdentifier("password-new")
            } footer: {
                Text("At least \(minimumLength) characters. You stay signed in here, and are signed out everywhere else you signed in with your password.")
            }
            Section {
                ActionButton(title: String(localized: "Change password"), pending: runner.isPending("password"), disabled: !valid) {
                    Task {
                        let ok = await runner.run("password", success: String(localized: "Password changed")) {
                            code = try await model.changePassword(current: current, new: new).map(IdentifiedText.init(text:))
                        }
                        if ok {
                            current = ""
                            new = ""
                            saved = true
                        } else if runner.failure?.code == "WRONG_PASSWORD" {
                            // The new one was fine and stays; only the wrong one is typed again.
                            current = ""
                        }
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("password-save")
                if saved {
                    Label("Password changed", systemImage: "checkmark.circle.fill").foregroundStyle(Color.statusGood).accessibilityIdentifier("password-changed")
                }
            }
        }
        // Typing again means another, unsaved change: the earlier confirmation no longer describes the form.
        .onChange(of: new) { _, now in if !now.isEmpty { saved = false } }
        .navigationTitle("My password")
        .managerToolbar()
        .actionFeedback(runner)
        .sheet(item: $code) { code in
            OneTimeCodeView(title: String(localized: "Recovery code"),
                            explanation: String(localized: "Your password changed, so your old recovery code no longer works. Write this one down and keep it somewhere safe."),
                            code: code.text, done: String(localized: "I saved it")) { model.confirmRecoveryCode(code.text) }
        }
    }
}

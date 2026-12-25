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
                if workspace.can("team.manage") {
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
                        }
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

import SwiftUI

enum ManagerTab: Hashable {
    case overview, orders, kitchen, inventory, more
}

/// Owner and manager navigation: five tabs along the bottom on iPhone and iPad.
///
/// On iPad the system would float the tabs in the title bar, where five of them do not fit beside
/// a screen's own buttons in portrait (the last ones end up behind a chevron). The tab view is
/// therefore told it is compact, which keeps the bar at the bottom, and each screen is handed the
/// real size class back so its own layout still uses the iPad's width.
struct ManagerShell: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.horizontalSizeClass) private var sizeClass
    let workspace: Workspace
    @State private var tab: ManagerTab = .overview

    var body: some View {
        TabView(selection: $tab) {
            if workspace.canAny(["orders.view", "kitchen.view"]) {
                Tab("Overview", systemImage: "gauge.with.dots.needle.33percent", value: ManagerTab.overview) {
                    NavigationStack { OverviewScreen(workspace: workspace, tab: $tab) }.environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.can("orders.view") {
                Tab("Orders", systemImage: "list.bullet.rectangle", value: ManagerTab.orders) {
                    NavigationStack { OrdersScreen(workspace: workspace) }.environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.canAny(["kitchen.view", "expedite.view", "kitchen.work"]) {
                Tab("Kitchen", systemImage: "flame", value: ManagerTab.kitchen) {
                    NavigationStack {
                        BoardScreen(workspace: workspace, mode: .expediter)
                            .navigationTitle("Kitchen")
                            .managerToolbar()
                    }
                    .environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.can("inventory.view") {
                Tab("Inventory", systemImage: "shippingbox", value: ManagerTab.inventory) {
                    NavigationStack { InventoryScreen(workspace: workspace) }.environment(\.horizontalSizeClass, sizeClass)
                }
            }
            Tab("More", systemImage: "ellipsis.circle", value: ManagerTab.more) {
                NavigationStack { MoreScreen(workspace: workspace) }.environment(\.horizontalSizeClass, sizeClass)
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
                // The full label is on the sign-in screen and at the top of More.
                ToolbarItem(placement: .topBarTrailing) { EnvironmentBadge(label: label, compact: sizeClass == .compact) }
            }
        }
    }
}

/// Everything that is not a daily tab, grouped by the job it serves.
struct MoreScreen: View {
    @EnvironmentObject private var model: AppModel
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
            }
            if workspace.canAny(["config.manage", "business.manage"]) {
                Section("Setup") {
                    NavigationLink {
                        SetupScreen(workspace: workspace)
                    } label: {
                        Label("Setup checklist", systemImage: "checklist")
                    }
                    .accessibilityIdentifier("more-setup")
                }
            }
            // A section is shown only when this person can open something in it.
            if workspace.canAny(["recipes.manage", "config.manage", "inventory.view", "pos.manage"]) {
                Section("Menu and kitchen") {
                    if workspace.canAny(["recipes.manage", "config.manage", "inventory.view"]) {
                        NavigationLink {
                            RecipesScreen(workspace: workspace)
                        } label: {
                            Label("Recipes", systemImage: "book")
                        }
                        .accessibilityIdentifier("more-recipes")
                    }
                    if workspace.canAny(["recipes.manage", "config.manage", "pos.manage"]) {
                        NavigationLink {
                            MenuRoutingScreen(workspace: workspace)
                        } label: {
                            Label("Menu and routing", systemImage: "arrow.triangle.branch")
                        }
                        .accessibilityIdentifier("more-menu")
                        NavigationLink {
                            StationsScreen(workspace: workspace)
                        } label: {
                            Label("Stations", systemImage: "square.grid.2x2")
                        }
                        .accessibilityIdentifier("more-stations")
                    }
                }
            }
            Section("People and devices") {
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
            if workspace.canAny(["orders.view", "exceptions.manage", "expedite.view", "diagnostics.view", "audit.view", "export.run"]) {
                Section("Review") {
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
                }
            }
            if workspace.canAny(["pos.manage", "diagnostics.view", "config.manage", "business.manage", "exceptions.manage"]) {
                Section("System") {
                    if workspace.canAny(["pos.manage", "diagnostics.view"]) {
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
                            Label("Location settings", systemImage: "gearshape")
                        }
                        .accessibilityIdentifier("more-settings")
                    }
                    if workspace.canAny(["exceptions.manage", "business.manage", "diagnostics.view"]) {
                        NavigationLink {
                            RecoveryScreen(workspace: workspace)
                        } label: {
                            Label("Recovery", systemImage: "cross.case")
                        }
                    }
                }
            }
            #if DEBUG
            if workspace.can("pos.manage"), model.meta?.developmentControls == true {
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
        .navigationTitle("More")
        .managerToolbar()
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

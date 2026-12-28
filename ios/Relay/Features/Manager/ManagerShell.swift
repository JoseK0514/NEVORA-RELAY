import SwiftUI

enum ManagerTab: Hashable {
    case today, kitchen, inventory, setup
}

enum TodayRoute: Hashable {
    case stations, kitchen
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
    @State private var todayPath: [TodayRoute] = []

    private var kitchen: some View {
        BoardScreen(workspace: workspace, mode: .expediter)
            .navigationTitle("Kitchen")
            .managerToolbar()
            .modifier(SampleOrderToolbar(isDemo: workspace.isDemo && workspace.canAny(["config.manage", "pos.manage"])))
    }

    var body: some View {
        TabView(selection: $tab) {
            if workspace.canAny(["orders.view", "kitchen.view"]) {
                Tab("Today", systemImage: "sun.max", value: ManagerTab.today) {
                    NavigationStack(path: $todayPath) {
                        TodayScreen(workspace: workspace)
                            .navigationDestination(for: TodayRoute.self) { route in
                                switch route {
                                case .stations:
                                    OverviewScreen(workspace: workspace, tab: $tab) {
                                        // Replace the station summary so one native swipe returns
                                        // to the original Today list at its existing scroll offset.
                                        todayPath = [.kitchen]
                                    }
                                case .kitchen:
                                    kitchen.navigationBarTitleDisplayMode(.inline)
                                }
                            }
                    }
                    .environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.canAny(["kitchen.view", "expedite.view", "kitchen.work"]) {
                Tab("Kitchen", systemImage: "flame", value: ManagerTab.kitchen) {
                    NavigationStack { kitchen }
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
            FormSection {
                VStack(alignment: .leading, spacing: 4) {
                    Text(workspace.businessName).font(.headline)
                    Text("\(workspace.location.name) · \(workspace.userName) · \(Format.role(workspace.role))")
                        .font(.subheadline)
                        .foregroundStyle(Color.quiet)
                    if let label = model.environmentLabel {
                        Text(label).font(.footnote).foregroundStyle(Color.quiet)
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
                FormSection("Menu and stations") {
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
            if workspace.canAny(["team.manage", "team.kitchen", "devices.manage"]) {
                FormSection("Team and devices") {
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
                }
            }
            FormSection("You") {
                // A shared device is opened with a PIN, and a password is never typed on one.
                if !workspace.isSharedDevice {
                    NavigationLink {
                        MyAccountScreen()
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("My account")
                                // Owners only: a manager who forgets the password gets a code from the owner.
                                if model.session?.user.recoveryCodeSaved != nil, model.savedRecoveryCode == nil {
                                    Text("Your recovery code isn’t saved yet.")
                                        .font(.footnote)
                                        .foregroundStyle(Color.quiet)
                                }
                            }
                        } icon: {
                            Image(systemName: "person.crop.circle")
                        }
                    }
                    .accessibilityIdentifier("my-account")
                }
                NavigationLink {
                    ChangePinScreen()
                } label: {
                    Label("My PIN", systemImage: "number")
                }
                .accessibilityIdentifier("my-pin")
            }
            if workspace.canAny(["pos.manage", "diagnostics.view", "config.manage", "business.manage"]) {
                FormSection("POS and restaurant") {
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
                FormSection("Records") {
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
                FormSection {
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
            FormSection {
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
                FormSection(verbatim: business.name) {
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

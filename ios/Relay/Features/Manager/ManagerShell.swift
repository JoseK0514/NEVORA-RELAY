import SwiftUI

enum ManagerTab: Hashable {
    case today, kitchen, inventory, setup
}

/// Keep the destination stable when the live summary refreshes during a push.
enum KitchenRoute: Hashable {
    case stations
    case handoffs(serviceDay: String)
}

/// Owner and manager navigation: four tabs along the bottom on iPhone and iPad. Today is what needs
/// someone and how the day goes, Kitchen is what is happening, Inventory is what is on the shelf, and
/// Setup is everything that is arranged once and then left alone.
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

    private var kitchen: some View {
        BoardScreen(workspace: workspace, mode: .expediter)
            .navigationTitle("Kitchen")
            // In the bar, like the station's: the board's bar is solid and covers a large title.
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if workspace.canAny(["orders.view", "kitchen.view"]) {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink(value: KitchenRoute.stations) {
                            Label("Right now", systemImage: "square.grid.2x2")
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("kitchen-now")
                    }
                }
            }
            .modifier(PracticeOrderToolbar(isDemo: workspace.isDemo && workspace.canAny(["config.manage", "pos.manage"])))
            .navigationDestination(for: KitchenRoute.self) { route in
                switch route {
                case .stations:
                    OverviewScreen(workspace: workspace)
                case .handoffs(let day):
                    if workspace.can("orders.view") {
                        OrdersScreen(workspace: workspace, initialState: "handed_off", serviceDay: day)
                    }
                }
            }
    }

    var body: some View {
        TabView(selection: $tab) {
            if workspace.canAny(["orders.view", "kitchen.view"]) {
                Tab("Today", systemImage: "sun.max", value: ManagerTab.today) {
                    NavigationStack {
                        TodayScreen(workspace: workspace) { tab = .kitchen }
                    }
                    .environment(\.horizontalSizeClass, sizeClass)
                }
            }
            if workspace.seesKitchen {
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

/// What is arranged once and then left alone, in five rows. Each says what is behind it.
struct SetupTabScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace

    private var severalLocations: Bool { (model.session?.businesses ?? []).flatMap(\.locations).count > 1 }

    var body: some View {
        List {
            FormSection {
                if severalLocations {
                    NavigationLink { LocationPicker() } label: { whoAndWhere }
                        .accessibilityIdentifier("switch-location")
                } else {
                    whoAndWhere
                }
            }
            if workspace.isDemo, !workspace.isSharedDevice, workspace.can("business.manage") {
                DemoSection(runner: runner, full: true)
            }
            FormSection {
                if workspace.canAny(["recipes.manage", "config.manage", "pos.manage"]) {
                    row(String(localized: "Menu"), String(localized: "Dishes, their stations and recipes"), symbol: "menucard", id: "more-menu") {
                        MenuScreen(workspace: workspace)
                    }
                }
                if workspace.canAny(["team.manage", "team.kitchen", "devices.manage"]) {
                    row(String(localized: "Team and devices"), String(localized: "People, PINs and kitchen screens"), symbol: "person.2", id: "more-team") {
                        TeamAndDevicesScreen(workspace: workspace)
                    }
                }
                if workspace.canAny(["config.manage", "business.manage"]) {
                    row(String(localized: "Restaurant"), workspace.showsPOS ? String(localized: "Name, time zone, late tickets and POS") : String(localized: "Name, time zone and late tickets"),
                        symbol: "building.2", id: "more-settings") {
                        LocationSettingsScreen(workspace: workspace)
                    }
                } else if workspace.showsPOS {
                    row(String(localized: "POS connection"), String(localized: "Where tickets come from"), symbol: "point.3.connected.trianglepath.dotted", id: "more-integration") {
                        IntegrationScreen(workspace: workspace)
                    }
                }
                // A shared device is opened with a PIN, and a password is never typed on one.
                if workspace.isSharedDevice {
                    row(String(localized: "My PIN"), nil, symbol: "number", id: "my-pin") { ChangePinScreen() }
                } else {
                    // Owners only: a manager who forgets the password gets a code from the owner.
                    let unsaved = model.session?.user.recoveryCodeSaved != nil && model.savedRecoveryCode == nil
                    row(String(localized: "My account"), unsaved ? String(localized: "Your recovery code isn’t saved yet.") : String(localized: "Email, password, PIN and sign out"),
                        symbol: "person.crop.circle", id: "my-account") {
                        MyAccountScreen(workspace: workspace)
                    }
                }
                if MoreScreen.hasSomething(for: workspace) {
                    row(String(localized: "More"), MoreScreen.contents(for: workspace), symbol: "ellipsis.circle", id: "more-more") {
                        MoreScreen(workspace: workspace)
                    }
                }
            }
            if workspace.isSharedDevice {
                FormSection {
                    Button {
                        Task { await model.lock() }
                    } label: {
                        Label("Lock device", systemImage: "lock.fill")
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("lock-device")
                }
            }
        }
        .navigationTitle("Setup")
        .actionFeedback(runner)
    }

    private var whoAndWhere: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(workspace.businessName).font(.headline)
            Text("\(workspace.location.name) · \(workspace.userName) · \(Format.role(workspace.role))")
                .font(.subheadline)
                .foregroundStyle(Color.quiet)
            if severalLocations { Text("Switch location").font(.subheadline.weight(.semibold)).foregroundStyle(Color.accentColor) }
        }
        .accessibilityElement(children: .combine)
    }

    private func row(_ title: String, _ about: String?, symbol: String, id: String, @ViewBuilder _ destination: @escaping () -> some View) -> some View {
        NavigationLink(destination: destination) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    if let about { Text(about).font(.subheadline).foregroundStyle(Color.quiet) }
                }
                .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: symbol)
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        }
        .accessibilityIdentifier(id)
    }
}

/// What is needed now and then: the checklist, what went wrong, and the records kept of everything.
struct MoreScreen: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var runner = ActionRunner()
    let workspace: Workspace

    static func hasSomething(for workspace: Workspace) -> Bool {
        workspace.canAny(["config.manage", "business.manage", "exceptions.manage", "expedite.view", "diagnostics.view", "audit.view", "export.run", "team.manage"])
            || seesStationsOnly(workspace)
    }

    /// What this person finds there, for the row that opens it.
    static func contents(for workspace: Workspace) -> String {
        if !workspace.isDemo, workspace.canAny(["config.manage", "business.manage"]) { return String(localized: "Setup checklist, problems and records") }
        if workspace.seesProblems { return workspace.canAny(["audit.view", "export.run"]) ? String(localized: "Problems and records") : String(localized: "Problems") }
        return workspace.canAny(["audit.view", "export.run"]) ? String(localized: "Records") : String(localized: "Right now")
    }

    /// Someone without a Kitchen tab still reads how the stations are doing.
    private static func seesStationsOnly(_ workspace: Workspace) -> Bool { !workspace.seesKitchen && workspace.can("orders.view") }

    var body: some View {
        List {
            FormSection {
                if !workspace.isDemo, workspace.canAny(["config.manage", "business.manage"]) {
                    row(String(localized: "Setup checklist"), "checklist", id: "more-setup") { SetupScreen(workspace: workspace) }
                }
                if workspace.seesProblems {
                    row(String(localized: "Problems"), "exclamationmark.bubble", id: "more-exceptions") { ExceptionsScreen(workspace: workspace) }
                }
                if Self.seesStationsOnly(workspace) {
                    row(String(localized: "Right now"), "square.grid.2x2", id: "more-now") { OverviewScreen(workspace: workspace) }
                }
                if workspace.canAny(["exceptions.manage", "business.manage", "diagnostics.view"]) {
                    row(String(localized: "Backup recovery"), "cross.case", id: "more-recovery") { RecoveryScreen(workspace: workspace) }
                }
            }
            if workspace.canAny(["audit.view", "export.run"]) {
                FormSection("Records") {
                    if workspace.can("audit.view") {
                        row(String(localized: "Audit log"), "doc.text.magnifyingglass", id: "more-audit") { AuditScreen(workspace: workspace) }
                    }
                    if workspace.can("export.run") {
                        row(String(localized: "Export"), "square.and.arrow.up", id: "more-export") { ExportScreen(workspace: workspace) }
                    }
                }
            }
            if workspace.can("team.manage"), !workspace.isDemo {
                FormSection {
                    row(String(localized: "Support access"), "person.badge.shield.checkmark", id: "more-support") { SupportAccessScreen(workspace: workspace) }
                }
            }
            if !workspace.isDemo, !workspace.isSharedDevice, workspace.canAny(["business.manage", "config.manage"]) {
                OpenDemoSection(runner: runner)
            }
            #if DEBUG
            if !workspace.isDemo, workspace.can("pos.manage"), model.meta?.developmentControls == true {
                FormSection {
                    row(String(localized: "Simulated POS"), "hammer", id: "more-simpos") { SimulatedPOSScreen(workspace: workspace) }
                } header: {
                    Text("Testing tools")
                } footer: {
                    Text("Sends test tickets the same way a real POS does. Not part of release builds.")
                }
            }
            #endif
        }
        .navigationTitle("More")
        .actionFeedback(runner)
    }

    private func row(_ title: String, _ symbol: String, id: String, @ViewBuilder _ destination: @escaping () -> some View) -> some View {
        NavigationLink(destination: destination) { Label(title, systemImage: symbol) }
            .accessibilityIdentifier(id)
    }
}

/// Signing out is asked about first, wherever its button stands.
struct SignOutButton: View {
    @Binding var asking: Bool

    var body: some View {
        Button(role: .destructive) {
            asking = true
        } label: {
            // A list gives an icon its own tint, which left it green beside red words.
            Label {
                Text("Sign out").foregroundStyle(Color.statusCritical)
            } icon: {
                Image(systemName: "rectangle.portrait.and.arrow.right").foregroundStyle(Color.statusCritical)
            }
        }
        .frame(minHeight: 44)
        .accessibilityIdentifier("sign-out")
    }
}

private struct SignOutQuestion: ViewModifier {
    @EnvironmentObject private var model: AppModel
    @Binding var asking: Bool

    func body(content: Content) -> some View {
        content.confirmationDialog("Sign out of Relay on this device?", isPresented: $asking, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
            Button("Cancel", role: .cancel) {}
        }
    }
}

extension View {
    func asksToSignOut(_ asking: Binding<Bool>) -> some View { modifier(SignOutQuestion(asking: asking)) }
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
    }
}

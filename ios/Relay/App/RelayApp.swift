import SwiftUI

@main
struct RelayApp: App {
    @StateObject private var model: AppModel
    /// Above every screen and sheet: what the app switcher sees, and the way back in with Face ID.
    private let shield: PrivacyShield
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let model = AppModel()
        _model = StateObject(wrappedValue: model)
        shield = PrivacyShield(model: model)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .task { await model.start() }
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .active:
                        Task { await model.becameActive() }
                    case .background:
                        model.enteredBackground()
                    default:
                        break
                    }
                }
        }
    }
}

/// Chooses the top-level screen from what the server says this session may do.
struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The screen before this one.
    @State private var before = AppModel.Phase.launching

    /// Fade into the workspace and out of the connecting screen, but remove private content immediately
    /// on lock or sign-out.
    static func entryAnimation(for phase: AppModel.Phase, after before: AppModel.Phase = .ready, reduceMotion: Bool) -> Animation? {
        guard !reduceMotion else { return nil }
        if phase == .ready { return .easeOut(duration: 0.28) }
        return before == .launching || before == .unreachable ? .easeOut(duration: 0.2) : nil
    }

    var body: some View {
        ZStack {
            if let code = model.recoveryCode {
                SaveRecoveryCodeView(code: code)
            } else {
                screen
            }
        }
        .alert("Couldn’t confirm that you saved the code", isPresented: $model.codeReceiptMissing) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Keep the code you wrote down. Setup may still remind you to save it.")
        }
        .animation(Self.entryAnimation(for: model.phase, after: before, reduceMotion: reduceMotion), value: model.phase)
        // From the saved code into the restaurant, and only there: a sign-out takes the code away at once.
        .animation(reduceMotion || model.recoveryCode != nil || model.phase != .ready ? nil : .easeOut(duration: 0.28), value: model.recoveryCode == nil)
        .onChange(of: model.phase) { _, now in before = now }
    }

    private var screen: some View {
        Group {
            switch model.phase {
            case .launching:
                LoadingState(label: String(localized: "Connecting…"))
            case .notConfigured:
                ContentUnavailableView {
                    Label("Not connected to a server", systemImage: "icloud.slash")
                } description: {
                    Text("This copy of Relay hasn’t been set up to reach a server, so there is nothing to sign in to yet. Ask whoever gave you the app for a copy that has.")
                        .foregroundStyle(Color.quiet)
                }
            case .unreachable:
                UnreachableView()
            case .signedOut:
                WelcomeView()
            case .deviceLocked:
                DeviceUnlockView()
            case .ready:
                ReadyView().transition(.opacity)
            }
        }
    }
}

private struct UnreachableView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ContentUnavailableView {
            Label("Can’t reach the server", systemImage: "wifi.exclamationmark")
        } description: {
            VStack(spacing: 6) {
                Text("Check that this device is connected. Relay keeps trying on its own.")
                #if DEBUG
                if let url = model.api?.baseURL {
                    Text(verbatim: "Development server: \(url.absoluteString). Start it with ./scripts/dev-up.")
                        .font(.footnote)
                }
                #endif
            }
            .foregroundStyle(Color.quiet)
        } actions: {
            Button("Try again") { Task { await model.start() } }
                .buttonStyle(.borderedProminent)
                .tint(Color.actionFill)
                .controlSize(.large)
                .accessibilityIdentifier("retry-connection")
        }
        // A kitchen screen on the wall has nobody to tap "Try again": keep trying until it works.
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                if Task.isCancelled { break }
                await model.start(quietly: true)
            }
        }
    }
}

/// Signed in: route by the device's purpose first, then by what the person may do.
private struct ReadyView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        // One location gives way to the other instead of cutting to it.
        ZStack { place }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.workspace?.locationId)
    }

    @ViewBuilder private var place: some View {
        if let workspace = model.workspace, let live = model.live {
            Group {
                switch workspace.deviceMode {
                case "station":
                    KitchenShell(workspace: workspace, mode: .station)
                case "expediter":
                    KitchenShell(workspace: workspace, mode: .expediter)
                default:
                    if Self.isManagement(workspace) {
                        ManagerShell(workspace: workspace)
                    } else if workspace.canAny(["expedite.view", "kitchen.handoff"]) {
                        KitchenShell(workspace: workspace, mode: .expediter)
                    } else if workspace.can("kitchen.work") {
                        KitchenShell(workspace: workspace, mode: .station)
                    } else {
                        ManagerShell(workspace: workspace)
                    }
                }
            }
            .modifier(FollowsLive(live: live))
            .id(workspace.locationId)
            .transition(.opacity)
        } else if model.session?.businesses.isEmpty == false || model.session?.kitchenStaff == true {
            NoLocationAccessView()
        } else {
            CreateRestaurantView()
        }
    }

    static func isManagement(_ workspace: Workspace) -> Bool {
        workspace.canAny(["config.manage", "team.manage", "inventory.view", "inventory.manage", "pos.manage", "business.manage", "audit.view", "diagnostics.view", "exceptions.manage"])
    }
}

/// A member whose work happens on a paired kitchen device, or whose access has no location yet.
private struct NoLocationAccessView: View {
    @EnvironmentObject private var model: AppModel
    @State private var creating = false

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("Use a kitchen device", systemImage: "ipad.and.iphone")
            } description: {
                Text("Your account works on a device the restaurant has paired. Open Relay on that device and enter your PIN.").foregroundStyle(Color.quiet)
            } actions: {
                NavigationLink("My account") { MyAccountScreen() }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.actionFill)
                    .controlSize(.large)
                    .accessibilityIdentifier("my-account")
                Button("Sign out") { Task { await model.signOut() } }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                if model.session?.businesses.isEmpty == true {
                    Button("Create restaurant") { creating = true }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("own-restaurant")
                }
            }
            .navigationTitle("Relay")
            .sheet(isPresented: $creating) { CreateRestaurantView(offersDemo: false) }
        }
    }
}

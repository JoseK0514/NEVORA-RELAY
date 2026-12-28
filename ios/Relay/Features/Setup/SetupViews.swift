import SwiftUI

/// A new owner names the business and its first location. Businesses and locations are separate:
/// a business can gain locations later without being rebuilt.
struct CreateRestaurantView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    /// The first screen of a new account also offers the demo. Opened from the demo it is a sheet.
    var offersDemo = true
    @StateObject private var runner = ActionRunner()
    @State private var businessName = ""
    @State private var locationName = ""
    @State private var timezone = TimeZone.current.identifier
    @State private var cutoff = Date(timeIntervalSince1970: 4 * 3600)
    @State private var confirmSignOut = false

    private enum Name { case business, location }
    @FocusState private var missing: Name?

    private func isBlank(_ name: String) -> Bool { name.trimmingCharacters(in: .whitespaces).isEmpty }
    private var valid: Bool { !isBlank(businessName) && !isBlank(locationName) }

    var body: some View {
        NavigationStack {
            Form {
                FormSection {
                    TextField("Restaurant name", text: $businessName).properName().focused($missing, equals: .business).accessibilityIdentifier("business-name")
                    TextField("First location, e.g. Main kitchen", text: $locationName).properName().focused($missing, equals: .location).accessibilityIdentifier("location-name")
                } header: {
                    Text("Your restaurant")
                }
                FormSection {
                    NavigationLink {
                        TimeZonePicker(selection: $timezone)
                    } label: {
                        ValueRow(label: String(localized: "Time zone"), value: timezone.replacingOccurrences(of: "_", with: " "))
                    }
                    DatePicker("Service day starts at", selection: $cutoff, displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, ServiceDay.utc)
                } footer: {
                    Text("Earlier orders count toward the day before.")
                }
                FormSection {
                    ActionButton(title: String(localized: "Create restaurant"), pending: runner.isPending("create")) {
                        // A gray button would not say which name is missing.
                        guard valid else { return missing = isBlank(businessName) ? .business : .location }
                        // The page goes away with its fields; a keyboard left open would cover the tabs of the new restaurant.
                        missing = nil
                        Task {
                            await runner.run("create") {
                                try await model.createRestaurant(businessName: businessName.trimmingCharacters(in: .whitespaces),
                                                                 locationName: locationName.trimmingCharacters(in: .whitespaces),
                                                                 timezone: timezone, cutoff: cutoffText) {
                                    // As a sheet it closes first: the place under it is about to change, and would leave it open and empty.
                                    if !offersDemo {
                                        dismiss()
                                        await afterTheSlide {}
                                    }
                                }
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("create-restaurant")
                }
                if offersDemo {
                    OpenDemoSection(runner: runner)
                    FormSection {
                        NavigationLink("My account") { MyAccountScreen() }
                            .accessibilityIdentifier("my-account")
                        Button("Sign out") {
                            // Nothing typed is kept after signing out, so ask first once there is something to lose.
                            if businessName.isEmpty, locationName.isEmpty {
                                Task { await model.signOut() }
                            } else {
                                confirmSignOut = true
                            }
                        }
                        .frame(minHeight: 44)
                    }
                }
            }
            .confirmationDialog("Sign out without creating the restaurant?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) { Task { await model.signOut() } }
                Button("Keep editing", role: .cancel) {}
            } message: {
                Text("What you typed here isn’t saved.")
            }
            .navigationTitle("Set up")
            .toolbar {
                if !offersDemo {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }.disabled(runner.busy)
                    }
                }
            }
            .actionFeedback(runner)
            // Not while the answer is on its way: it could no longer be shown.
            .interactiveDismissDisabled(runner.busy)
        }
    }

    private var cutoffText: String {
        let seconds = Int(cutoff.timeIntervalSince1970) % 86400
        return String(format: "%02d:%02d", seconds / 3600, (seconds % 3600) / 60)
    }
}

/// Setup progress lives on the server, so it survives closing the app and continues on any device.
struct SetupScreen: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var live: LiveStore
    @StateObject private var loader = Loader<SetupProgress>("/setup")
    @StateObject private var feedback = ActionRunner()
    let workspace: Workspace
    @State private var connecting = false

    var body: some View {
        LoadedContent(loader: loader, retry: load) { setup in
            List {
                let kitchen = SetupGroup.kitchen(setup), stock = SetupGroup.stock(setup)
                let next = (kitchen + stock).first { !$0.done }
                FormSection {
                    Text(Self.summary(setup))
                        .font(.headline)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("setup-progress")
                }
                FormSection {
                    ForEach(kitchen) { row($0, isNext: $0 == next) }
                }
                FormSection {
                    ForEach(stock) { row($0, isNext: $0 == next) }
                } header: {
                    Text("Then your stock")
                } footer: {
                    Text("An item without a recipe still goes to the kitchen.")
                }
            }
            .refreshable { await load() }
        }
        .navigationTitle("Setup checklist")
        .sheet(isPresented: $connecting) {
            ConnectPOSSheet { outcome in
                switch outcome {
                case .ready:
                    feedback.confirm(String(localized: "POS connected and menu imported"))
                case .needsLocation, .locationNotChosen:
                    feedback.confirm(String(localized: "POS connected. Next: choose its location."))
                case .menuNotImported:
                    feedback.failure = ActionRunner.Failure(
                        title: String(localized: "Location chosen. Menu not imported."),
                        message: String(localized: "The POS is connected and its location is saved. Tap “Connect your POS” to try the menu again."),
                        reasons: []
                    )
                }
                Task { await load() }
            }
        }
        .task(id: live.changeCount) { await load() }
        .actionFeedback(feedback)
    }

    @ViewBuilder private func row(_ group: SetupGroup, isNext: Bool) -> some View {
        let label = HStack(alignment: .top, spacing: 12) {
            Image(systemName: group.done ? "checkmark.circle.fill" : (isNext ? "arrow.right.circle.fill" : "circle"))
                .foregroundStyle(group.done ? Color.statusGood : (isNext ? Color.accentColor : Color.quiet))
                .font(.title3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(group.title).font(.headline).foregroundStyle(Color.primary)
                if let left = group.left { Text(left).font(.subheadline).foregroundStyle(isNext ? Color.accentColor : Color.quiet) }
            }
            .multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(group.done ? Text("Done") : (isNext ? Text("Next step") : Text("Not done")))

        if group.next?.key == "pos_connect" {
            Button { connecting = true } label: { label }
                .accessibilityIdentifier("setup-\(group.id)")
        } else {
            // A finished step opens where it is looked after.
            NavigationLink { destination(group.next?.key ?? group.steps.first?.key ?? "") } label: { label }
                .accessibilityIdentifier("setup-\(group.id)")
        }
    }

    @ViewBuilder private func destination(_ key: String) -> some View {
        switch key {
        case "pos_connect", "pos_map", "menu": IntegrationScreen(workspace: workspace)
        case "stations": StationsScreen(workspace: workspace)
        case "routing": MenuScreen(workspace: workspace)
        case "test_ticket": TestTicketScreen(workspace: workspace)
        case "recipes": MenuScreen(workspace: workspace, show: .withoutRecipe)
        case "opening_count": OpeningCountScreen(workspace: workspace)
        case "team", "device": TeamAndDevicesScreen(workspace: workspace)
        default: LocationSettingsScreen(workspace: workspace)
        }
    }

    /// One line for where setup stands: the kitchen first, then stock.
    static func summary(_ setup: SetupProgress) -> String {
        if setup.complete { return String(localized: "Setup is complete. The kitchen is live and stock is being tracked.") }
        if setup.kitchenLive { return String(localized: "The kitchen is live. Next: stock") }
        let groups = SetupGroup.kitchen(setup)
        return String(localized: "\(groups.filter(\.done).count) of \(groups.count) steps done")
    }

    private func load() async {
        await loader.load { try await model.get("/setup") }
    }
}
